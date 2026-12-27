const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

function trailingPartialMatchLen(textLower: string, target: string): number {
  const maxCheck = Math.min(textLower.length, target.length - 1);
  for (let len = maxCheck; len >= 1; len--) {
    if (textLower.endsWith(target.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

/**
 * Streaming filter that strips <think>...</think> blocks cleanly even when
 * tag boundaries are split across arbitrary SSE chunks.
 */
export class ThinkTagFilter {
  private inThink = false;
  private buffer = '';

  push(chunk: string): string {
    if (!chunk) return '';
    this.buffer += chunk;
    let out = '';

    while (this.buffer.length > 0) {
      const lower = this.buffer.toLowerCase();
      if (!this.inThink) {
        const idx = lower.indexOf(OPEN_TAG);
        if (idx !== -1) {
          out += this.buffer.slice(0, idx);
          this.buffer = this.buffer.slice(idx + OPEN_TAG.length);
          this.inThink = true;
          continue;
        }
        const hold = trailingPartialMatchLen(lower, OPEN_TAG);
        if (hold > 0) {
          out += this.buffer.slice(0, this.buffer.length - hold);
          this.buffer = this.buffer.slice(this.buffer.length - hold);
        } else {
          out += this.buffer;
          this.buffer = '';
        }
        break;
      } else {
        const idx = lower.indexOf(CLOSE_TAG);
        if (idx !== -1) {
          this.buffer = this.buffer.slice(idx + CLOSE_TAG.length);
          this.inThink = false;
          continue;
        }
        // Keep only a tiny tail in case </think> is split across chunks
        const hold = trailingPartialMatchLen(lower, CLOSE_TAG);
        this.buffer = hold > 0 ? this.buffer.slice(this.buffer.length - hold) : '';
        break;
      }
    }

    return out;
  }

  flush(): string {
    if (this.inThink) {
      this.buffer = '';
      return '';
    }
    const rem = this.buffer;
    this.buffer = '';
    return rem;
  }
}

export function stripThinkTags(text: string): string {
  const filter = new ThinkTagFilter();
  return (filter.push(text) + filter.flush()).trim();
}

export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

const NARRATION_MARKER = '<<<NARRATION>>>';
const META_MARKER = '<<<META_JSON>>>';

/**
 * Two-section streaming parser for single-call scene narration:
 *   <<<NARRATION>>> (optional; prose streams live)
 *   <<<META_JSON>>> (buffered so raw JSON never leaks into prose)
 */
export class DelimiterStreamParser {
  private mode: 'start' | 'narration' | 'meta' = 'start';
  private buffer = '';
  private narrationAcc = '';
  private metaAcc = '';
  private sawMetaDelimiter = false;
  private readonly onNarrationDelta: (chunk: string) => void;

  constructor(onNarrationDelta: (chunk: string) => void) {
    this.onNarrationDelta = onNarrationDelta;
  }

  private emitNarration(chunk: string) {
    if (!chunk) return;
    this.narrationAcc += chunk;
    this.onNarrationDelta(chunk);
  }

  push(chunk: string): void {
    if (!chunk) return;
    if (this.mode === 'meta') {
      this.metaAcc += chunk;
      return;
    }

    this.buffer += chunk;

    if (this.mode === 'start') {
      const trimmedStart = this.buffer.trimStart();
      if (trimmedStart.startsWith(NARRATION_MARKER)) {
        const markerPos = this.buffer.indexOf(NARRATION_MARKER);
        this.buffer = this.buffer.slice(markerPos + NARRATION_MARKER.length).replace(/^\r?\n/, '');
        this.mode = 'narration';
      } else if (trimmedStart.length > 0 && NARRATION_MARKER.startsWith(trimmedStart)) {
        // Wait for more characters to confirm <<<NARRATION>>>
        return;
      } else if (trimmedStart.length > 0) {
        // Small model omitted <<<NARRATION>>> — treat directly as narration!
        this.mode = 'narration';
      } else {
        return;
      }
    }

    if (this.mode === 'narration') {
      const metaIdx = this.buffer.indexOf(META_MARKER);
      if (metaIdx !== -1) {
        this.emitNarration(this.buffer.slice(0, metaIdx));
        this.metaAcc += this.buffer.slice(metaIdx + META_MARKER.length);
        this.buffer = '';
        this.mode = 'meta';
        this.sawMetaDelimiter = true;
        return;
      }

      // Hold back trailing potential prefix of <<<META_JSON>>> (up to 15 chars)
      // Also guard generic '<<<' in case small model typos the tag name slightly
      const hold = Math.max(
        trailingPartialMatchLen(this.buffer, META_MARKER),
        this.buffer.endsWith('<') ? 1 : this.buffer.endsWith('<<') ? 2 : 0,
      );

      // If buffer already contains '<<<' (e.g. a misspelled delimiter like '<<<META>>>'), hold from '<<<'
      const tripleIdx = this.buffer.indexOf('<<<');
      if (tripleIdx !== -1) {
        if (tripleIdx > 0) {
          this.emitNarration(this.buffer.slice(0, tripleIdx));
          this.buffer = this.buffer.slice(tripleIdx);
        }
        // Wait until finish or full META_MARKER arrives (cap wait at 40 chars if it was prose),
        // but preserve any later '<<<' or trailing partial prefix of META_MARKER in the buffer.
        if (this.buffer.length > 40 && !this.buffer.includes('{')) {
          const nextTriple = this.buffer.indexOf('<<<', 3);
          if (nextTriple !== -1) {
            this.emitNarration(this.buffer.slice(0, nextTriple));
            this.buffer = this.buffer.slice(nextTriple);
          } else {
            const safeEnd = Math.max(3, this.buffer.length - hold);
            this.emitNarration(this.buffer.slice(0, safeEnd));
            this.buffer = this.buffer.slice(safeEnd);
          }
        }
        return;
      }

      if (hold > 0) {
        this.emitNarration(this.buffer.slice(0, this.buffer.length - hold));
        this.buffer = this.buffer.slice(this.buffer.length - hold);
      } else {
        this.emitNarration(this.buffer);
        this.buffer = '';
      }
    }
  }

  finish(): { narration: string; metaRaw: string; hasMetaDelimiter: boolean } {
    if (this.mode !== 'meta' && this.buffer.length > 0) {
      const tripleIdx = this.buffer.indexOf('<<<');
      if (tripleIdx !== -1) {
        // Drop malformed trailing delimiter + JSON so raw JSON never leaks into prose
        this.emitNarration(this.buffer.slice(0, tripleIdx));
        this.metaAcc += this.buffer.slice(tripleIdx);
      } else {
        this.emitNarration(this.buffer);
      }
      this.buffer = '';
    }
    return {
      narration: this.narrationAcc.trim(),
      metaRaw: this.metaAcc.trim(),
      hasMetaDelimiter: this.sawMetaDelimiter,
    };
  }
}
