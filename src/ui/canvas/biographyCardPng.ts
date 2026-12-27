import type { Biography, WorldSave } from '@/types/world';

export interface BiographyCardData {
  worldTitle: string;
  generationLabel: string;
  name: string;
  lifespanLabel: string;
  epithet: string;
  eulogy: string;
  causeOfDeath: string;
  retired: boolean;
  summaryText: string;
  highlights: string[];
  footerSeal: string;
}

/**
 * Extracts clean, deterministic display data for rendering a rice-paper biography card PNG.
 */
export function buildBiographyCardData(bio: Biography, save: WorldSave): BiographyCardData {
  const lifespan = Math.max(0, bio.deathYear - bio.birthYear);
  const retired = Boolean(bio.retired);
  const summaryRaw = (bio.aiPolishedSummary || bio.summary || '').replace(/\s+/g, ' ').trim();
  const starredHighlights = save.narrativeLog
    .filter((e) => e.starred && e.year >= bio.birthYear && e.year <= bio.deathYear)
    .map((e) => `★ ${e.text.replace(/\s+/g, ' ').trim().slice(0, 42)}`)
    .filter(Boolean);
  const mergedHighlights = Array.from(new Set([...starredHighlights, ...(bio.highlights ?? [])])).slice(
    0,
    4,
  );
  return {
    worldTitle: save.worldTitle || '大世书',
    generationLabel: `第 ${bio.generation} 世`,
    name: bio.name,
    lifespanLabel: retired
      ? `${bio.birthYear} — ${bio.deathYear} 年 · 功成归隐（${lifespan} 岁）`
      : `${bio.birthYear} — ${bio.deathYear} 年 · 享年 ${lifespan} 岁`,
    epithet: bio.epithet?.trim() || '凡尘过客',
    eulogy: bio.eulogy?.trim() || '生逢浮世，冷暖自知；身后一卷，留待后人。',
    causeOfDeath: retired ? '功成归隐' : bio.deathCause || '寿终',
    retired,
    summaryText: summaryRaw.slice(0, 260),
    highlights: mergedHighlights,
    footerSeal: `大世书 · 录于 ${save.year} 年`,
  };
}

function wrapCjkText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const ch of text) {
    if (ch === '\n') {
      lines.push(cur);
      cur = '';
      if (lines.length >= maxLines) break;
      continue;
    }
    const test = cur + ch;
    if (ctx.measureText(test).width > maxWidth && cur.length > 0) {
      lines.push(cur);
      cur = ch;
      if (lines.length >= maxLines) break;
    } else {
      cur = test;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }
  if (lines.length === maxLines && text.length > lines.join('').length) {
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
  }
  return lines;
}

/**
 * Renders an antique vertical rice-paper commemorative biography card on an offscreen Canvas.
 */
export function renderBiographyCardCanvas(data: BiographyCardData): HTMLCanvasElement {
  const W = 680;
  const H = 920;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  // Antique rice-paper gradient base
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#f7f0df');
  bg.addColorStop(0.5, '#f2e8d0');
  bg.addColorStop(1, '#eae0c4');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle paper fiber speckles
  ctx.fillStyle = 'rgba(130, 108, 76, 0.07)';
  for (let i = 0; i < 180; i++) {
    const fx = (i * 97 + 23) % W;
    const fy = (i * 131 + 47) % H;
    ctx.fillRect(fx, fy, (i % 3) + 1, 1);
  }

  // Double traditional ink border
  ctx.strokeStyle = '#4b3b2b';
  ctx.lineWidth = 3;
  ctx.strokeRect(24, 24, W - 48, H - 48);
  ctx.strokeStyle = '#9c8668';
  ctx.lineWidth = 1;
  ctx.strokeRect(34, 34, W - 68, H - 68);

  // Header: World title & generation
  ctx.fillStyle = '#6c5a45';
  ctx.font = '18px "Noto Serif SC", "Songti SC", serif';
  ctx.textAlign = 'center';
  ctx.fillText(`《${data.worldTitle}》 · ${data.generationLabel}`, W / 2, 86);

  // Decorative hairline
  ctx.strokeStyle = '#b9a281';
  ctx.beginPath();
  ctx.moveTo(140, 106);
  ctx.lineTo(W - 140, 106);
  ctx.stroke();

  // Character name
  ctx.fillStyle = '#241c14';
  ctx.font = 'bold 42px "Noto Serif SC", "Songti SC", serif';
  ctx.fillText(data.name, W / 2, 166);

  // Lifespan & cause
  ctx.fillStyle = '#5a4a38';
  ctx.font = '18px "Noto Serif SC", "Songti SC", serif';
  ctx.fillText(data.lifespanLabel, W / 2, 204);

  // Vermilion seal box for epithet
  const sealText = data.epithet;
  ctx.font = 'bold 20px "Noto Serif SC", "Songti SC", serif';
  const sealW = Math.max(120, ctx.measureText(sealText).width + 38);
  const sealX = (W - sealW) / 2;
  const sealY = 228;
  ctx.fillStyle = '#9a2920';
  ctx.fillRect(sealX, sealY, sealW, 40);
  ctx.strokeStyle = '#f7f0df';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(sealX + 4, sealY + 4, sealW - 8, 32);
  ctx.fillStyle = '#fdf8ef';
  ctx.fillText(sealText, W / 2, sealY + 27);

  // Eulogy quote block
  ctx.fillStyle = '#6d3528';
  ctx.font = 'italic 20px "Noto Serif SC", "Songti SC", serif';
  const eulogyLines = wrapCjkText(ctx, `「${data.eulogy}」`, W - 150, 3);
  let y = 312;
  for (const line of eulogyLines) {
    ctx.fillText(line, W / 2, y);
    y += 32;
  }

  // Divider
  y += 12;
  ctx.strokeStyle = '#c5b192';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(76, y);
  ctx.lineTo(W - 76, y);
  ctx.stroke();

  // Main biography summary
  y += 42;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#2c231a';
  ctx.font = '19px "Noto Serif SC", "Songti SC", serif';
  const summaryLines = wrapCjkText(ctx, data.summaryText, W - 152, 8);
  for (const line of summaryLines) {
    ctx.fillText(line, 76, y);
    y += 32;
  }

  // Highlights section if space permits
  if (data.highlights.length > 0 && y < H - 150) {
    y += 16;
    ctx.fillStyle = '#735c42';
    ctx.font = 'bold 17px "Noto Serif SC", "Songti SC", serif';
    ctx.fillText('生平纪要', 76, y);
    y += 28;
    ctx.fillStyle = '#3a2e22';
    ctx.font = '16px "Noto Serif SC", "Songti SC", serif';
    for (const h of data.highlights) {
      if (y > H - 108) break;
      const hLines = wrapCjkText(ctx, `· ${h}`, W - 152, 2);
      for (const hl of hLines) {
        if (y > H - 108) break;
        ctx.fillText(hl, 76, y);
        y += 25;
      }
    }
  }

  // Footer colophon & red stamp
  ctx.textAlign = 'left';
  ctx.fillStyle = '#7c6a54';
  ctx.font = '15px "Noto Serif SC", "Songti SC", serif';
  ctx.fillText(
    data.retired ? `归宿：${data.causeOfDeath}` : `卒因：${data.causeOfDeath}`,
    76,
    H - 56,
  );

  ctx.textAlign = 'right';
  ctx.fillText(data.footerSeal, W - 116, H - 56);

  // Small red square chop
  ctx.fillStyle = '#9a2920';
  ctx.fillRect(W - 102, H - 78, 32, 32);
  ctx.fillStyle = '#fdf8ef';
  ctx.font = 'bold 14px "Noto Serif SC", "Songti SC", serif';
  ctx.textAlign = 'center';
  ctx.fillText('世录', W - 86, H - 57);

  return canvas;
}

export function downloadBiographyCardPng(bio: Biography, save: WorldSave): boolean {
  if (typeof document === 'undefined') return false;
  const data = buildBiographyCardData(bio, save);
  const canvas = renderBiographyCardCanvas(data);
  const dataUrl = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `dashishu-生平纪念-第${bio.generation}世-${bio.name}.png`;
  a.click();
  return true;
}
