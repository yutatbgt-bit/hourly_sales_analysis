/**
 * export.js
 * 時間帯別売上分析 A4印刷対応 2枚PNGエクスポーター（白背景・ライト高コントラスト固定）
 *
 * - 1枚目（A4横向き 2970×2100px / 254DPI / 余白10mm）:
 *   ヘッダー ＋ KPIグラフィックカード6枚（スパークライン・対比バッジ含む） ＋ メイン複合グラフ（＋時間帯構成比バー）
 * - 2枚目（A4縦向き 2100×2970px / 254DPI / 余白10mm）:
 *   ヘッダー ＋ 時間帯別実績・累計・比較対比テーブル（横スクロール隠れ列・縦スクロール行を含む全列・全行を1枚に完全収録）
 *
 * セキュリティ・品質方針:
 * - DOM挿入・innerHTML・SVG foreignObject 等を一切使用せず純粋な Canvas 2D API のみで合成（XSS / Canvas Taint 耐性）
 * - すべての描画文字列から制御文字・Bidi制御文字を除去し最大長を制限
 * - リソース上限（最大行数・最大テキスト長）と非同期競合防止を徹底
 */
(function (global) {
  'use strict';

  const Fmt = global.Fmt;
  const HourlyChart = global.HourlyChart;

  // A4 @ 10px/mm (254 DPI)
  const A4_LANDSCAPE_W = 2970;
  const A4_LANDSCAPE_H = 2100;
  const A4_PORTRAIT_W = 2100;
  const A4_PORTRAIT_H = 2970;
  const MARGIN_PX = 100; // 10mm 印刷セーフティマージン

  const MAX_DRAW_TEXT_LENGTH = 220;
  const MAX_EXPORT_ROWS = 48;
  const SECOND_DOWNLOAD_DELAY_MS = 260;
  const URL_REVOKE_DELAY_MS = 4000;

  const FONT_BASE = "'Inter', 'Hiragino Kaku Gothic ProN', 'Meiryo', sans-serif";
  const FONT_NUM = "'Outfit', 'Inter', 'Meiryo', sans-serif";

  const PALETTE = Object.freeze({
    pageBg: '#ffffff',
    cardBg: '#f8fafc',
    cardWhite: '#ffffff',
    border: '#cbd5e1',
    borderStrong: '#94a3b8',
    borderSubtle: '#e2e8f0',
    textMain: '#0f172a',
    textSub: '#334155',
    textMuted: '#64748b',
    textInactive: '#94a3b8',
    tableHeaderBg: '#f1f5f9',
    tableGroupHourBg: '#e2e8f0',
    tableGroupCumBg: '#e0e7ff',
    tableGroupCmpBg: '#fef3c7',
    tableZebraBg: '#f8fafc',
    tableFooterBg: '#e2e8f0',
    sales: '#0284c7',
    customers: '#059669',
    items: '#7c3aed',
    price: '#b45309',
    discountRate: '#e11d48',
    discount: '#d97706',
    upText: '#047857',
    upBg: '#ecfdf5',
    upBorder: '#6ee7b7',
    downText: '#be123c',
    downBg: '#fff1f2',
    downBorder: '#fda4af',
    neutralText: '#475569',
    neutralBg: '#f1f5f9',
    neutralBorder: '#cbd5e1',
    peakBg: '#fef3c7',
    peakBorder: '#f59e0b',
    peakText: '#92400e'
  });

  const HEAT_RGB = Object.freeze({
    sales: '2, 132, 199',
    customers: '5, 150, 105',
    items: '124, 58, 237',
    discount: '217, 119, 6',
    'discount-rate': '225, 29, 72'
  });

  /** 制御文字およびBidi制御文字を除去して長さを制限 */
  function cleanText(value, maxLen) {
    const limit = Number.isInteger(maxLen) && maxLen > 0 ? maxLen : MAX_DRAW_TEXT_LENGTH;
    return String(value === null || value === undefined ? '' : value)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '')
      .slice(0, limit);
  }

  function withAlpha(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return 'rgba(2, 132, 199, ' + alpha + ')';
    const n = parseInt(m[1], 16);
    return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + alpha + ')';
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function fillRoundRect(ctx, x, y, w, h, r, fillStyle, strokeStyle, lineWidth) {
    roundRectPath(ctx, x, y, w, h, r);
    if (fillStyle) {
      ctx.fillStyle = fillStyle;
      ctx.fill();
    }
    if (strokeStyle) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth || 1.5;
      ctx.stroke();
    }
  }

  /**
   * セルやカード幅からはみ出さないようフォントサイズを自動縮小してテキストを描画
   */
  function drawFittedText(ctx, rawText, x, y, maxWidth, options) {
    const text = cleanText(rawText, options && options.maxChars);
    if (!text || maxWidth <= 4) return 0;
    const opts = options || {};
    const weight = opts.weight || '600';
    const family = opts.family || FONT_BASE;
    const minSize = opts.minSize || 11;
    let size = opts.size || 22;

    ctx.save();
    ctx.fillStyle = opts.color || PALETTE.textMain;
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = opts.baseline || 'middle';

    ctx.font = weight + ' ' + size + 'px ' + family;
    let measured = ctx.measureText(text).width;
    while (measured > maxWidth && size > minSize) {
      size -= 1;
      ctx.font = weight + ' ' + size + 'px ' + family;
      measured = ctx.measureText(text).width;
    }

    ctx.fillText(text, x, y, maxWidth);
    ctx.restore();
    return Math.min(measured, maxWidth);
  }

  /** ピルバッジを描画し、描画した幅を返す */
  function drawBadge(ctx, rawText, x, y, maxW, style) {
    const text = cleanText(rawText, 60);
    if (!text) return 0;
    const st = style || {};
    const fontSize = st.fontSize || 18;
    const padX = st.padX || 14;
    const h = st.height || 32;

    ctx.save();
    ctx.font = (st.weight || '700') + ' ' + fontSize + 'px ' + (st.family || FONT_NUM);
    const textW = Math.min(ctx.measureText(text).width, Math.max(20, (maxW || 400) - padX * 2));
    const badgeW = textW + padX * 2;

    fillRoundRect(
      ctx,
      x,
      y - h / 2,
      badgeW,
      h,
      st.radius || 8,
      st.bg || PALETTE.neutralBg,
      st.border || PALETTE.neutralBorder,
      1.5
    );

    ctx.fillStyle = st.color || PALETTE.neutralText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + badgeW / 2, y + 0.5, textW + 2);
    ctx.restore();
    return badgeW;
  }

  /** KPIカード内ミニスパークライン（折れ線＋面塗り＋比較破線）をCanvas 2Dで直接高精細描画 */
  function drawMiniSparkline(ctx, rect, primaryValues, compareValues, color) {
    const hasP = Array.isArray(primaryValues) && primaryValues.some((v) => Fmt.isNum(v) && v >= 0);
    const hasC = Array.isArray(compareValues) && compareValues.some((v) => Fmt.isNum(v) && v >= 0);
    if (!hasP && !hasC) return;

    const len = Math.max(hasP ? primaryValues.length : 0, hasC ? compareValues.length : 0);
    if (len < 2) return;

    let maxVal = 0;
    const scan = (arr) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((v) => {
        if (Fmt.isNum(v) && v > maxVal) maxVal = v;
      });
    };
    scan(primaryValues);
    scan(compareValues);
    if (maxVal <= 0) maxVal = 1;

    const padX = 8;
    const padTop = 10;
    const padBottom = (hasP && hasC) ? 26 : 10;
    const plotX = rect.x + padX;
    const plotY = rect.y + padTop;
    const plotW = rect.w - padX * 2;
    const plotH = rect.h - padTop - padBottom;
    if (plotW <= 10 || plotH <= 10) return;

    const xOf = (idx) => plotX + (idx / (len - 1)) * plotW;
    const yOf = (val) => plotY + plotH - (Math.max(0, val) / (maxVal * 1.05)) * plotH;

    // ベースライン
    ctx.save();
    ctx.strokeStyle = PALETTE.borderSubtle;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(plotX, plotY + plotH);
    ctx.lineTo(plotX + plotW, plotY + plotH);
    ctx.stroke();

    const drawSeries = (values, isDashed, fillArea) => {
      if (!Array.isArray(values)) return;
      let segments = [];
      let currentSeg = [];
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (Fmt.isNum(v) && v >= 0) {
          currentSeg.push({ x: xOf(i), y: yOf(v) });
        } else if (currentSeg.length > 0) {
          segments.push(currentSeg);
          currentSeg = [];
        }
      }
      if (currentSeg.length > 0) segments.push(currentSeg);

      segments.forEach((seg) => {
        if (seg.length === 0) return;
        if (fillArea && seg.length >= 2) {
          const grad = ctx.createLinearGradient(0, plotY, 0, plotY + plotH);
          grad.addColorStop(0, withAlpha(color, hasP && hasC ? 0.20 : 0.28));
          grad.addColorStop(1, withAlpha(color, 0.01));
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.moveTo(seg[0].x, plotY + plotH);
          seg.forEach((pt) => ctx.lineTo(pt.x, pt.y));
          ctx.lineTo(seg[seg.length - 1].x, plotY + plotH);
          ctx.closePath();
          ctx.fill();
        }

        ctx.strokeStyle = isDashed ? withAlpha(color, 0.68) : color;
        ctx.lineWidth = isDashed ? 2.4 : 3.2;
        ctx.setLineDash(isDashed ? [6, 5] : []);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        seg.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        });
        ctx.stroke();

        if (seg.length === 1) {
          ctx.setLineDash([]);
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(seg[0].x, seg[0].y, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    };

    if (hasC) drawSeries(compareValues, true, !hasP);
    if (hasP) drawSeries(primaryValues, false, true);

    // 分析・比較ミニ凡例
    if (hasP && hasC) {
      const legY = rect.y + rect.h - 10;
      ctx.setLineDash([]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(rect.x + rect.w - 148, legY);
      ctx.lineTo(rect.x + rect.w - 128, legY);
      ctx.stroke();
      drawFittedText(ctx, '分析', rect.x + rect.w - 123, legY, 44, {
        size: 14, weight: '600', color: PALETTE.textMuted
      });

      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = withAlpha(color, 0.72);
      ctx.beginPath();
      ctx.moveTo(rect.x + rect.w - 72, legY);
      ctx.lineTo(rect.x + rect.w - 52, legY);
      ctx.stroke();
      ctx.setLineDash([]);
      drawFittedText(ctx, '比較', rect.x + rect.w - 47, legY, 44, {
        size: 14, weight: '600', color: PALETTE.textMuted
      });
    }
    ctx.restore();
  }

  /** 横積み上げ時間帯構成比バーの描画 */
  function drawStackedShareBar(ctx, x, y, w, h, bandStats, showPercentLabel) {
    if (!Array.isArray(bandStats) || bandStats.length === 0) return;
    const total = bandStats.reduce((acc, st) => acc + (Fmt.isNum(st.sales) && st.sales > 0 ? st.sales : 0), 0);
    if (total <= 0) return;

    ctx.save();
    roundRectPath(ctx, x, y, w, h, Math.min(10, h / 2));
    ctx.clip();

    ctx.fillStyle = PALETTE.borderSubtle;
    ctx.fillRect(x, y, w, h);

    let curX = x;
    bandStats.forEach((st, idx) => {
      const share = st.sales > 0 ? (st.sales / total) * 100 : 0;
      const segW = idx === bandStats.length - 1 ? Math.max(0, x + w - curX) : (share / 100) * w;
      if (segW <= 0) return;

      ctx.fillStyle = st.band.color || '#0284c7';
      ctx.fillRect(curX, y, segW, h);

      if (showPercentLabel && share >= 6.5 && segW >= 62) {
        drawFittedText(ctx, share.toFixed(1) + '%', curX + segW / 2, y + h / 2 + 0.5, segW - 10, {
          size: Math.min(19, Math.round(h * 0.56)),
          weight: '700',
          family: FONT_NUM,
          color: '#ffffff',
          align: 'center'
        });
      }
      curX += segW;
    });
    ctx.restore();

    roundRectPath(ctx, x, y, w, h, Math.min(10, h / 2));
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  /** レポート共通上部ヘッダー描画 */
  function drawPageHeader(ctx, x, y, w, titleText, badges, subtitleText) {
    ctx.save();
    // 左アクセントバー
    fillRoundRect(ctx, x, y + 2, 10, 86, 5, PALETTE.sales, null, 0);

    let cursorX = x + 26;
    const titleY = y + 28;
    const titleW = drawFittedText(ctx, titleText, cursorX, titleY, w * 0.58, {
      size: 38,
      weight: '700',
      color: PALETTE.textMain
    });
    cursorX += titleW + 18;

    if (Array.isArray(badges)) {
      badges.forEach((b) => {
        if (!b || !b.text) return;
        const bw = drawBadge(ctx, b.text, cursorX, titleY, 340, {
          fontSize: 19,
          height: 36,
          padX: 14,
          radius: 18,
          bg: b.bg || PALETTE.neutralBg,
          border: b.border || PALETTE.neutralBorder,
          color: b.color || PALETTE.textSub,
          family: FONT_BASE
        });
        cursorX += bw + 10;
      });
    }

    drawFittedText(ctx, subtitleText, x + 26, y + 73, w - 30, {
      size: 21,
      weight: '500',
      color: PALETTE.textSub
    });

    // 下部区切り線
    ctx.strokeStyle = PALETTE.border;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y + 100);
    ctx.lineTo(x + w, y + 100);
    ctx.stroke();
    ctx.restore();
  }

  /** 時間帯区分ごとの売上・構成比を算出 */
  function computeBandStats(ds, activeBands) {
    if (!ds || !ds.totals || !Fmt.isNum(ds.totals.sales) || ds.totals.sales <= 0 || !Array.isArray(activeBands) || activeBands.length === 0) {
      return [];
    }
    const total = ds.totals.sales;
    return activeBands.map((band) => {
      const sales = ds.slots
        .filter((s) => s.hasData && s.hour >= band.from && s.hour <= band.to)
        .reduce((acc, s) => acc + (s.sales ?? 0), 0);
      const share = total > 0 ? (sales / total) * 100 : 0;
      return { band, sales, share };
    });
  }

  function toneStyleForDiff(diffValue, goodDirection) {
    if (!Fmt.isNum(diffValue) || diffValue === 0) {
      return { text: PALETTE.textMain, badgeBg: PALETTE.neutralBg, badgeBorder: PALETTE.neutralBorder, badgeText: PALETTE.neutralText };
    }
    const isGood = goodDirection === 'down' ? diffValue < 0 : diffValue > 0;
    return isGood
      ? { text: PALETTE.upText, badgeBg: PALETTE.upBg, badgeBorder: PALETTE.upBorder, badgeText: PALETTE.upText }
      : { text: PALETTE.downText, badgeBg: PALETTE.downBg, badgeBorder: PALETTE.downBorder, badgeText: PALETTE.downText };
  }

  // ===========================================================================
  // 1枚目: A4横向き (2970 × 2100 px) — KPIグラフィックカード6枚 ＋ メイン複合グラフ
  // ===========================================================================

  function buildPage1Canvas(payload) {
    const canvas = document.createElement('canvas');
    canvas.width = A4_LANDSCAPE_W;
    canvas.height = A4_LANDSCAPE_H;
    const ctx = canvas.getContext('2d');

    // 純白背景
    ctx.fillStyle = PALETTE.pageBg;
    ctx.fillRect(0, 0, A4_LANDSCAPE_W, A4_LANDSCAPE_H);

    const primary = payload.primary || null;
    const compare = payload.compare || null;
    const baseDS = primary || compare;
    if (!baseDS) throw new Error('出力対象データがありません。');

    const hasPrimary = Boolean(primary);
    const hasCompare = Boolean(compare);
    const hasBoth = hasPrimary && hasCompare;
    const isCompareOnly = !hasPrimary && hasCompare;
    const isAvg = payload.aggMode === 'avg';

    const contentX = MARGIN_PX;
    const contentY = MARGIN_PX;
    const contentW = A4_LANDSCAPE_W - MARGIN_PX * 2; // 2770

    // 1. ヘッダー (Y: 100..200)
    const modeLabel = isAvg ? '時間帯平均' : '時間帯合算';
    let subText = '';
    if (primary) {
      subText = '分析: ' + primary.meta.dateLabel + ' ' + primary.meta.storeName +
        (primary.fileCount > 1 ? ' (' + primary.fileCount + '件)' : '');
      if (compare) {
        subText += '   ／   比較: ' + compare.meta.dateLabel + ' ' + compare.meta.storeName +
          (compare.fileCount > 1 ? ' (' + compare.fileCount + '件)' : '');
      }
      subText += '   ｜   対象時間帯: 08:00 〜 23:00';
    } else if (compare) {
      subText = '比較データ単体: ' + compare.meta.dateLabel + ' ' + compare.meta.storeName +
        (compare.fileCount > 1 ? ' (' + compare.fileCount + '件)' : '') + '   ｜   対象時間帯: 08:00 〜 23:00';
    }

    drawPageHeader(
      ctx,
      contentX,
      contentY - 6,
      contentW,
      '時間帯別売上分析',
      [
        { text: '店舗: ' + (payload.currentProfile || baseDS.meta.storeName || '全店'), bg: '#eff6ff', border: '#93c5fd', color: '#1d4ed8' },
        { text: modeLabel, bg: '#fef3c7', border: '#fcd34d', color: '#92400e' }
      ],
      subText
    );

    // 2. KPI 6枚カードグリッド (3列 × 2段) (Y: 214..670)
    const kpiStartY = contentY + 114;
    const colGap = 26;
    const rowGap = 18;
    const cardW = Math.floor((contentW - colGap * 2) / 3); // 906
    const cardH = 216;

    const t = baseDS.totals;
    const peak = t.peak || {};
    const compareSuffix = isCompareOnly ? '（比較）' : '';

    const curSlot = payload.cutoffContext ? payload.cutoffContext.curSlot : null;
    const cmpSlot = payload.cutoffContext ? payload.cutoffContext.cmpSlot : null;
    const cTotals = compare ? compare.totals : null;

    const curCumSales = hasBoth ? (curSlot && Fmt.isNum(curSlot.cumSales) ? curSlot.cumSales : t.sales) : t.sales;
    const curCumCustomers = hasBoth ? (curSlot && Fmt.isNum(curSlot.cumCustomers) ? curSlot.cumCustomers : t.customers) : t.customers;
    const curCumItems = hasBoth ? (curSlot && Fmt.isNum(curSlot.cumItems) ? curSlot.cumItems : t.items) : t.items;

    const cmpCumSales = hasBoth ? (cmpSlot && Fmt.isNum(cmpSlot.cumSales) ? cmpSlot.cumSales : (!curSlot && cTotals ? cTotals.sales : null)) : null;
    const cmpCumCustomers = hasBoth ? (cmpSlot && Fmt.isNum(cmpSlot.cumCustomers) ? cmpSlot.cumCustomers : (!curSlot && cTotals ? cTotals.customers : null)) : null;
    const cmpCumItems = hasBoth ? (cmpSlot && Fmt.isNum(cmpSlot.cumItems) ? cmpSlot.cumItems : (!curSlot && cTotals ? cTotals.items : null)) : null;

    const pSeries = (key) => (primary ? primary.slots.map((s) => (s.hasData ? s[key] : null)) : null);
    const cSeries = (key) => (compare ? compare.slots.map((s) => (s.hasData ? s[key] : null)) : null);

    // 共通カード枠描画
    function drawCardShell(colIdx, rowIdx, accentColor, title) {
      const cx = contentX + colIdx * (cardW + colGap);
      const cy = kpiStartY + rowIdx * (cardH + rowGap);
      fillRoundRect(ctx, cx, cy, cardW, cardH, 16, PALETTE.cardBg, PALETTE.border, 1.8);

      // 左端カラーアクセント
      ctx.save();
      roundRectPath(ctx, cx, cy, cardW, cardH, 16);
      ctx.clip();
      ctx.fillStyle = accentColor;
      ctx.fillRect(cx, cy, 9, cardH);
      ctx.restore();

      drawFittedText(ctx, title, cx + 24, cy + 28, cardW - 40, {
        size: 19,
        weight: '700',
        color: PALETTE.textMuted
      });
      return { cx, cy };
    }

    // 標準比較KPIカード (1:売上, 2:客数, 3:打数, 4:単価)
    function drawMetricCard(colIdx, rowIdx, cfg) {
      const { cx, cy } = drawCardShell(colIdx, rowIdx, cfg.color, cfg.title);
      const hasSpark = Boolean(cfg.sparkKey);
      const textAreaW = hasSpark ? Math.floor(cardW * 0.60) - 26 : cardW - 44;

      if (hasBoth) {
        const r = Fmt.ratio(cfg.ratioCur, cfg.ratioBase);
        const diffForTone = Fmt.isNum(r) ? r - 100 : 0;
        const tone = toneStyleForDiff(diffForTone, 'up');

        const prefixW = drawFittedText(ctx, '比較比', cx + 24, cy + 74, 80, {
          size: 20, weight: '700', color: PALETTE.textMuted
        });
        drawFittedText(ctx, Fmt.ratioText(r), cx + 24 + prefixW + 10, cy + 72, textAreaW - prefixW - 12, {
          size: 42, weight: '700', family: FONT_NUM, color: tone.text
        });

        // 中段: 実績 ＋ 差分バッジ
        const actW = drawFittedText(ctx, cfg.actualText, cx + 24, cy + 122, textAreaW * 0.64, {
          size: 24, weight: '700', family: FONT_NUM, color: PALETTE.textMain
        });
        if (Fmt.isNum(cfg.diffVal)) {
          const dTone = toneStyleForDiff(cfg.diffVal, 'up');
          const sign = cfg.diffVal > 0 ? '+' : (cfg.diffVal < 0 ? '▲' : '');
          const diffStr = sign + cfg.formatDiff(Math.abs(cfg.diffVal));
          drawBadge(ctx, diffStr, cx + 24 + actW + 10, cy + 122, textAreaW - actW - 12, {
            fontSize: 17, height: 28, padX: 10, radius: 6,
            bg: dTone.badgeBg, border: dTone.badgeBorder, color: dTone.badgeText
          });
        }

        // 比較サブ行
        const tagW = drawBadge(ctx, '比較', cx + 24, cy + 158, 70, {
          fontSize: 14, height: 23, padX: 8, radius: 5,
          bg: '#e2e8f0', border: '#cbd5e1', color: '#475569', family: FONT_BASE
        });
        drawFittedText(ctx, cfg.compareText, cx + 24 + tagW + 8, cy + 158, textAreaW - tagW - 10, {
          size: 18, weight: '600', family: FONT_NUM, color: PALETTE.textSub
        });

        // 最下段ピーク/補足
        drawFittedText(ctx, cfg.subText, cx + 24, cy + 192, hasSpark ? cardW - 44 : textAreaW, {
          size: 17, weight: '500', color: PALETTE.textMuted
        });
      } else {
        drawFittedText(ctx, cfg.singleMainText, cx + 24, cy + 88, textAreaW, {
          size: 44, weight: '700', family: FONT_NUM, color: PALETTE.textMain
        });
        drawFittedText(ctx, cfg.subText, cx + 24, cy + 152, textAreaW, {
          size: 20, weight: '500', color: PALETTE.textSub
        });
      }

      if (hasSpark) {
        const sparkW = Math.floor(cardW * 0.37);
        drawMiniSparkline(
          ctx,
          { x: cx + cardW - sparkW - 16, y: cy + 44, w: sparkW, h: cardH - 68 },
          pSeries(cfg.sparkKey),
          cSeries(cfg.sparkKey),
          cfg.color
        );
      }
    }

    // 1. 売上
    drawMetricCard(0, 0, {
      color: PALETTE.sales,
      title: (isAvg ? '平均売上実績' : '売上合計実績') + compareSuffix,
      ratioCur: curCumSales,
      ratioBase: cmpCumSales,
      actualText: Fmt.yen(t.sales),
      diffVal: (hasBoth && Fmt.isNum(curCumSales) && Fmt.isNum(cmpCumSales)) ? curCumSales - cmpCumSales : null,
      formatDiff: (v) => Fmt.yen(v),
      compareText: Fmt.yen(cmpCumSales),
      singleMainText: Fmt.yen(t.sales),
      subText: peak.sales ? 'ピーク ' + peak.sales.label + '（' + Fmt.yen(peak.sales.value) + '）' : 'ピーク時間帯: -',
      sparkKey: 'sales'
    });

    // 2. 客数
    drawMetricCard(1, 0, {
      color: PALETTE.customers,
      title: (isAvg ? '平均客数実績' : '客数合計実績') + compareSuffix,
      ratioCur: curCumCustomers,
      ratioBase: cmpCumCustomers,
      actualText: Fmt.integer(t.customers, ' 人'),
      diffVal: (hasBoth && Fmt.isNum(curCumCustomers) && Fmt.isNum(cmpCumCustomers)) ? curCumCustomers - cmpCumCustomers : null,
      formatDiff: (v) => Fmt.integer(v, ' 人'),
      compareText: Fmt.integer(cmpCumCustomers, ' 人'),
      singleMainText: Fmt.integer(t.customers, ' 人'),
      subText: peak.customers ? 'ピーク ' + peak.customers.label + '（' + Fmt.integer(peak.customers.value, '人') + '）' : 'ピーク時間帯: -',
      sparkKey: 'customers'
    });

    // 3. 打数
    drawMetricCard(2, 0, {
      color: PALETTE.items,
      title: (isAvg ? '平均買上打数' : '買上打数合計') + compareSuffix,
      ratioCur: curCumItems,
      ratioBase: cmpCumItems,
      actualText: Fmt.integer(t.items, ' 打数'),
      diffVal: (hasBoth && Fmt.isNum(curCumItems) && Fmt.isNum(cmpCumItems)) ? curCumItems - cmpCumItems : null,
      formatDiff: (v) => Fmt.integer(v, ' 打数'),
      compareText: Fmt.integer(cmpCumItems, ' 打数'),
      singleMainText: Fmt.integer(t.items, ' 打数'),
      subText: '買上打数: ' + Fmt.decimal(t.itemsPerCustomer, ' 打数/人'),
      sparkKey: 'items'
    });

    // 4. 単価 (客単価 / 一品単価)
    drawMetricCard(0, 1, {
      color: PALETTE.price,
      title: '客単価 ／ 一品単価',
      ratioCur: t.avgSpend,
      ratioBase: cTotals ? cTotals.avgSpend : null,
      actualText: '客単価: ' + Fmt.yen(t.avgSpend),
      diffVal: (hasBoth && cTotals && Fmt.isNum(t.avgSpend) && Fmt.isNum(cTotals.avgSpend)) ? t.avgSpend - cTotals.avgSpend : null,
      formatDiff: (v) => Fmt.yen(v),
      compareText: cTotals ? ('客単価: ' + Fmt.yen(cTotals.avgSpend) + ' ／ 一品: ' + Fmt.yen(cTotals.avgItemPrice)) : '-',
      singleMainText: Fmt.yen(t.avgSpend),
      subText: '一品単価: ' + Fmt.yen(t.avgItemPrice),
      sparkKey: null
    });

    // 5. 値引率 ／ 値引金額
    (function drawDiscountCard() {
      const { cx, cy } = drawCardShell(1, 1, PALETTE.discountRate, '値引率 ／ 値引金額');
      const sparkW = Math.floor(cardW * 0.37);
      const textAreaW = cardW - sparkW - 48;

      drawFittedText(ctx, Fmt.percent(t.discountRate), cx + 24, cy + (hasBoth ? 74 : 88), textAreaW, {
        size: hasBoth ? 40 : 44, weight: '700', family: FONT_NUM, color: PALETTE.textMain
      });

      if (hasBoth && cTotals) {
        const d = Fmt.pointDiff(t.discountRate, cTotals.discountRate);
        const dTone = toneStyleForDiff(d, 'down');
        drawBadge(ctx, '比較差 ' + Fmt.pointText(d), cx + 24, cy + 120, textAreaW, {
          fontSize: 17, height: 28, padX: 10, radius: 6,
          bg: dTone.badgeBg, border: dTone.badgeBorder, color: dTone.badgeText
        });

        const tagW = drawBadge(ctx, '比較', cx + 24, cy + 156, 70, {
          fontSize: 14, height: 23, padX: 8, radius: 5,
          bg: '#e2e8f0', border: '#cbd5e1', color: '#475569', family: FONT_BASE
        });
        drawFittedText(
          ctx,
          '値引率: ' + Fmt.percent(cTotals.discountRate) + '（' + Fmt.yen(cTotals.discount) + '）',
          cx + 24 + tagW + 8,
          cy + 156,
          textAreaW - tagW - 10,
          { size: 17, weight: '600', family: FONT_NUM, color: PALETTE.textSub }
        );
      }

      const discSub = '値引額 ' + Fmt.yen(t.discount) +
        (peak.discountRate ? ' ／ 最大 ' + peak.discountRate.label + '（' + Fmt.percent(peak.discountRate.value) + '）' : '');
      drawFittedText(ctx, discSub, cx + 24, cy + (hasBoth ? 192 : 152), hasBoth ? cardW - 44 : textAreaW, {
        size: hasBoth ? 17 : 19, weight: '500', color: PALETTE.textMuted
      });

      drawMiniSparkline(
        ctx,
        { x: cx + cardW - sparkW - 16, y: cy + 44, w: sparkW, h: cardH - 68 },
        pSeries('discountRate'),
        cSeries('discountRate'),
        PALETTE.discountRate
      );
    })();

    // 6. 時間帯区分 売上構成比カード
    const activeBands = Array.isArray(payload.timeBands) ? payload.timeBands.filter((b) => b && b.enabled) : [];
    const primaryBandStats = computeBandStats(baseDS, activeBands);
    const compareBandStats = (hasBoth && compare) ? computeBandStats(compare, activeBands) : [];

    (function drawPeakSplitCard() {
      let splitTitle = '売上構成比';
      if (activeBands.length > 0 && activeBands.length <= 5) {
        splitTitle = activeBands.map((b) => b.name).join(' ／ ') + ' 売上構成比';
      } else if (activeBands.length > 5) {
        splitTitle = '時間帯別 売上構成比 (' + activeBands.length + '区分)';
      }
      if (isCompareOnly) splitTitle += '（比較）';

      const { cx, cy } = drawCardShell(2, 1, PALETTE.sales, splitTitle);
      const innerW = cardW - 44;

      if (primaryBandStats.length === 0) {
        drawFittedText(ctx, '-', cx + 24, cy + 86, innerW, { size: 36, weight: '700', color: PALETTE.textMain });
        drawFittedText(
          ctx,
          activeBands.length === 0 ? '有効な時間帯区分がありません' : activeBands.map((b) => b.name + ' -').join(' ／ '),
          cx + 24,
          cy + 146,
          innerW,
          { size: 18, weight: '500', color: PALETTE.textMuted }
        );
        return;
      }

      const mainShareStr = primaryBandStats.map((st) => st.band.name + ' ' + st.share.toFixed(1) + '%').join(' ／ ');
      const subSalesStr = primaryBandStats.map((st) => st.band.name + ' ' + Fmt.yen(st.sales)).join(' ／ ');

      drawFittedText(ctx, mainShareStr, cx + 24, cy + 66, innerW, {
        size: activeBands.length >= 4 ? 21 : 25,
        weight: '700',
        family: FONT_NUM,
        color: PALETTE.textMain
      });

      drawFittedText(ctx, subSalesStr, cx + 24, cy + 98, innerW, {
        size: 17,
        weight: '500',
        family: FONT_NUM,
        color: PALETTE.textSub
      });

      if (hasBoth && compareBandStats.length > 0) {
        const cmpShareStr = compareBandStats.map((st) => st.band.name + ' ' + st.share.toFixed(1) + '%').join(' ／ ');
        const tagW = drawBadge(ctx, '比較', cx + 24, cy + 128, 65, {
          fontSize: 13, height: 22, padX: 7, radius: 5,
          bg: '#e2e8f0', border: '#cbd5e1', color: '#475569', family: FONT_BASE
        });

        // 主力区分比率差バッジ
        const lead = [...primaryBandStats].sort((a, b) => b.sales - a.sales)[0];
        const cMatch = compareBandStats.find((c) => c.band.id === lead.band.id);
        let badgeUsedW = 0;
        if (lead && cMatch) {
          const diffPt = lead.share - cMatch.share;
          const dTone = toneStyleForDiff(diffPt, 'up');
          const diffLabel = lead.band.name + '差 ' + (diffPt >= 0 ? '+' : '') + diffPt.toFixed(1) + 'pt';
          badgeUsedW = drawBadge(ctx, diffLabel, cx + cardW - 172, cy + 28, 156, {
            fontSize: 15, height: 25, padX: 9, radius: 6,
            bg: dTone.badgeBg, border: dTone.badgeBorder, color: dTone.badgeText
          });
        }
        void badgeUsedW;

        drawFittedText(ctx, cmpShareStr, cx + 24 + tagW + 8, cy + 128, innerW - tagW - 10, {
          size: 16, weight: '600', family: FONT_NUM, color: PALETTE.textMuted
        });

        // 2段横積み上げバー (分析 / 比較)
        drawFittedText(ctx, '分析', cx + 24, cy + 163, 44, { size: 14, weight: '700', color: PALETTE.textSub });
        drawStackedShareBar(ctx, cx + 68, cy + 153, innerW - 44, 19, primaryBandStats, false);
        drawFittedText(ctx, '比較', cx + 24, cy + 190, 44, { size: 14, weight: '600', color: PALETTE.textMuted });
        drawStackedShareBar(ctx, cx + 68, cy + 180, innerW - 44, 19, compareBandStats, false);
      } else {
        drawStackedShareBar(ctx, cx + 24, cy + 148, innerW, 34, primaryBandStats, true);
      }
    })();

    // 3. メイン複合グラフカード (Y: 684..2000, H: 1316)
    const chartCardY = kpiStartY + cardH * 2 + rowGap + 22;
    const chartCardH = A4_LANDSCAPE_H - MARGIN_PX - chartCardY; // 約1316
    fillRoundRect(ctx, contentX, chartCardY, contentW, chartCardH, 18, PALETTE.cardWhite, PALETTE.border, 2);

    // グラフカードヘッダー
    const cardPadX = 28;
    const headerBaseY = chartCardY + 42;
    fillRoundRect(ctx, contentX + cardPadX, headerBaseY - 18, 6, 36, 3, PALETTE.price, null, 0);
    drawFittedText(ctx, '時間帯別 売上・客数・打数・値引率', contentX + cardPadX + 18, headerBaseY, 820, {
      size: 27, weight: '700', color: PALETTE.textMain
    });

    // 右側: 表示中指標の凡例チップ＋線種凡例を描画
    const vis = payload.visibility || {};
    const hasDiscountCol = Boolean((primary && primary.hasDiscountColumn) || (compare && compare.hasDiscountColumn));
    const legendItems = [];
    if (hasPrimary && vis.sales !== false) legendItems.push({ label: hasBoth ? '売上(分析)' : '売上', color: PALETTE.sales, type: 'bar' });
    if (hasCompare && vis.salesCompare !== false) legendItems.push({ label: '売上(比較)', color: PALETTE.sales, type: 'barCmp' });
    if (vis.customers) legendItems.push({ label: '客数', color: PALETTE.customers, type: 'line' });
    if (vis.items) legendItems.push({ label: '打数', color: PALETTE.items, type: 'line' });
    if (vis.discountRate) legendItems.push({ label: '値引率', color: PALETTE.discountRate, type: 'line' });
    if (hasDiscountCol && vis.discount) legendItems.push({ label: '値引金額', color: PALETTE.discount, type: 'bar' });

    let legRightX = contentX + contentW - cardPadX;
    if (hasBoth) {
      // 線種凡例 (実線=分析 / 破線=比較)
      const cmpLegW = 240;
      const lx = legRightX - cmpLegW;
      fillRoundRect(ctx, lx, headerBaseY - 18, cmpLegW, 36, 10, '#f8fafc', PALETTE.borderSubtle, 1.5);
      ctx.save();
      ctx.strokeStyle = PALETTE.textMain;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(lx + 14, headerBaseY);
      ctx.lineTo(lx + 38, headerBaseY);
      ctx.stroke();
      drawFittedText(ctx, '分析', lx + 44, headerBaseY, 60, { size: 17, weight: '700', color: PALETTE.textMain });

      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = PALETTE.textMuted;
      ctx.beginPath();
      ctx.moveTo(lx + 122, headerBaseY);
      ctx.lineTo(lx + 148, headerBaseY);
      ctx.stroke();
      ctx.setLineDash([]);
      drawFittedText(ctx, '比較', lx + 154, headerBaseY, 60, { size: 17, weight: '600', color: PALETTE.textSub });
      ctx.restore();
      legRightX = lx - 14;
    }

    for (let i = legendItems.length - 1; i >= 0; i--) {
      const item = legendItems[i];
      ctx.font = '700 17px ' + FONT_BASE;
      const tw = ctx.measureText(item.label).width;
      const pillW = tw + 44;
      const px = legRightX - pillW;
      fillRoundRect(ctx, px, headerBaseY - 17, pillW, 34, 17, withAlpha(item.color, 0.08), withAlpha(item.color, 0.38), 1.5);

      ctx.save();
      if (item.type === 'bar' || item.type === 'barCmp') {
        fillRoundRect(
          ctx,
          px + 13,
          headerBaseY - 7,
          15,
          14,
          3,
          withAlpha(item.color, item.type === 'barCmp' ? 0.28 : 0.78),
          item.color,
          1.5
        );
      } else {
        ctx.strokeStyle = item.color;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(px + 11, headerBaseY);
        ctx.lineTo(px + 29, headerBaseY);
        ctx.stroke();
        ctx.fillStyle = item.color;
        ctx.beginPath();
        ctx.arc(px + 20, headerBaseY, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      drawFittedText(ctx, item.label, px + 34, headerBaseY, tw + 6, {
        size: 17, weight: '700', color: item.color
      });
      legRightX = px - 10;
    }

    // 時間帯構成比バーを下部に描画するかどうか判定
    const mainShareBands = hasPrimary ? computeBandStats(primary, activeBands) : [];
    const cmpShareBands = hasCompare ? computeBandStats(compare, activeBands) : [];
    const showShareSection = mainShareBands.length > 0 || cmpShareBands.length > 0;
    const shareSectionH = showShareSection ? (mainShareBands.length > 0 && cmpShareBands.length > 0 ? 196 : 152) : 0;

    const chartPlotX = contentX + cardPadX;
    const chartPlotY = chartCardY + 78;
    const chartPlotW = contentW - cardPadX * 2;
    const chartPlotH = chartCardH - 96 - shareSectionH;

    const chartSnapshot = HourlyChart.renderMainForExport(chartPlotW, chartPlotH, primary, compare, vis);
    ctx.drawImage(chartSnapshot, chartPlotX, chartPlotY, chartPlotW, chartPlotH);

    // 下部時間帯構成比バーセクション
    if (showShareSection) {
      const shareTopY = chartPlotY + chartPlotH + 10;
      ctx.strokeStyle = PALETTE.borderSubtle;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(chartPlotX, shareTopY);
      ctx.lineTo(chartPlotX + chartPlotW, shareTopY);
      ctx.stroke();

      let curBarY = shareTopY + 14;
      if (mainShareBands.length > 0) {
        drawBadge(ctx, '分析構成比', chartPlotX, curBarY + 17, 130, {
          fontSize: 15, height: 28, padX: 10, radius: 6,
          bg: '#eff6ff', border: '#93c5fd', color: '#1d4ed8', family: FONT_BASE
        });
        drawStackedShareBar(ctx, chartPlotX + 122, curBarY, chartPlotW - 122, 34, mainShareBands, true);
        curBarY += 44;
      }

      if (cmpShareBands.length > 0) {
        drawBadge(ctx, '比較構成比', chartPlotX, curBarY + 17, 130, {
          fontSize: 15, height: 28, padX: 10, radius: 6,
          bg: '#f1f5f9', border: '#cbd5e1', color: '#475569', family: FONT_BASE
        });
        drawStackedShareBar(ctx, chartPlotX + 122, curBarY, chartPlotW - 122, 34, cmpShareBands, true);
        curBarY += 44;
      }

      // 区分凡例テキスト行
      const baseBandsForLegend = mainShareBands.length > 0 ? mainShareBands : cmpShareBands;
      const itemSlotW = Math.floor(chartPlotW / Math.max(1, baseBandsForLegend.length));
      baseBandsForLegend.forEach((bData, idx) => {
        const lx = chartPlotX + idx * itemSlotW;
        const ly = curBarY + 18;
        fillRoundRect(ctx, lx, ly - 9, 18, 18, 4, bData.band.color || PALETTE.sales, null, 0);
        const rangeText = String(bData.band.from).padStart(2, '0') + ':00〜' + String(bData.band.to).padStart(2, '0') + ':00';
        let labelStr = bData.band.name + '(' + rangeText + '): ' + Fmt.yen(bData.sales) + ' [' + bData.share.toFixed(1) + '%]';
        if (mainShareBands.length > 0 && cmpShareBands[idx]) {
          const diffPt = bData.share - cmpShareBands[idx].share;
          const sign = diffPt > 0 ? '+' : '';
          labelStr += ' (差 ' + sign + diffPt.toFixed(1) + 'pt)';
        }
        drawFittedText(ctx, labelStr, lx + 25, ly, itemSlotW - 34, {
          size: 18, weight: '600', family: FONT_NUM, color: PALETTE.textSub
        });
      });
    }

    return canvas;
  }

  // ===========================================================================
  // 2枚目: A4縦向き (2100 × 2970 px) — 全列・全行 時間帯推移テーブル
  // ===========================================================================

  function resolveColumnWeights(columns) {
    const weightMap = {
      hour: 1.05,
      sales: 1.24,
      customers: 0.86,
      items: 0.90,
      discount: 1.10,
      discountRate: 0.88,
      cumSales: 1.36,
      cumCustomers: 0.96,
      cumItems: 1.00,
      cumDiscount: 1.18,
      cumDiscountRate: 0.96,
      cmpSales: 1.12,
      cmpCustomers: 1.12,
      cmpItems: 1.12,
      cmpDiscountRate: 1.04
    };
    return columns.map((c) => weightMap[c.key] || 1.0);
  }

  function buildPage2Canvas(payload) {
    const canvas = document.createElement('canvas');
    canvas.width = A4_PORTRAIT_W;
    canvas.height = A4_PORTRAIT_H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = PALETTE.pageBg;
    ctx.fillRect(0, 0, A4_PORTRAIT_W, A4_PORTRAIT_H);

    const isCompareView = payload.tableView === 'compare';
    const currentDS = isCompareView ? payload.compare : payload.primary;
    const otherDS = isCompareView ? payload.primary : payload.compare;
    if (!currentDS || !Array.isArray(currentDS.slots)) {
      throw new Error('テーブル出力対象のデータがありません。');
    }

    const columns = Array.isArray(payload.tableColumns) && payload.tableColumns.length > 0
      ? payload.tableColumns
      : [];
    if (columns.length === 0) {
      throw new Error('テーブル列定義が不正です。');
    }

    const contentX = MARGIN_PX;
    const contentY = MARGIN_PX;
    const contentW = A4_PORTRAIT_W - MARGIN_PX * 2; // 1900
    const contentH = A4_PORTRAIT_H - MARGIN_PX * 2; // 2770

    // 1. ヘッダー
    const isAvg = payload.aggMode === 'avg';
    const modeLabel = isAvg ? '時間帯平均' : '時間帯合算';
    const viewSuffix = (payload.primary && payload.compare)
      ? (isCompareView ? '（比較データ）' : '（分析データ）')
      : (isCompareView ? '（比較データ）' : '');

    const sortCol = columns.find((c) => c.key === (payload.sort && payload.sort.key)) || columns[0];
    const sortDirText = (payload.sort && payload.sort.direction === 'desc') ? '降順 ▼' : '昇順 ▲';

    let subText = '対象: ' + currentDS.meta.dateLabel + ' ' + currentDS.meta.storeName;
    if (otherDS) {
      subText += '  ／  対比対象: ' + otherDS.meta.dateLabel + ' ' + otherDS.meta.storeName;
    }
    subText += '  ｜  並び順: ' + sortCol.label + ' (' + sortDirText + ')';

    drawPageHeader(
      ctx,
      contentX,
      contentY - 6,
      contentW,
      '時間帯別 実績データ一覧' + viewSuffix,
      [
        { text: '店舗: ' + (payload.currentProfile || currentDS.meta.storeName || '全店'), bg: '#eff6ff', border: '#93c5fd', color: '#1d4ed8' },
        { text: modeLabel, bg: '#fef3c7', border: '#fcd34d', color: '#92400e' }
      ],
      subText
    );

    // 2. 列幅配分（全列が横スクロールなしで contentW=1900px に完全収まる）
    const weights = resolveColumnWeights(columns);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const colWidths = weights.map((w) => Math.floor((w / totalWeight) * contentW));
    const widthRemainder = contentW - colWidths.reduce((a, b) => a + b, 0);
    colWidths[colWidths.length - 1] += widthRemainder;

    const colXs = [];
    let accX = contentX;
    for (let i = 0; i < colWidths.length; i++) {
      colXs.push(accX);
      accX += colWidths[i];
    }

    // 3. 行数と高さ計算（全行がA4縦1枚に確実に収まるよう動的フィット）
    const rawIndexes = Array.isArray(payload.sortedIndexes) && payload.sortedIndexes.length > 0
      ? payload.sortedIndexes
      : currentDS.slots.map((_, idx) => idx);
    const slotIndexes = rawIndexes.slice(0, MAX_EXPORT_ROWS);

    const tableTopY = contentY + 116;
    const footerNoteH = 44;
    const maxTableH = contentH - 116 - footerNoteH; // 2610
    const groupBarH = 46;
    const headerRowH = columns.length > 12 ? 72 : 64;
    const availBodyAndFootH = maxTableH - groupBarH - headerRowH;

    const rowCount = Math.max(1, slotIndexes.length);
    const idealRowH = Math.floor(availBodyAndFootH / (rowCount + 1.18));
    const rowH = Math.max(42, Math.min(106, idealRowH));
    const footerRowH = Math.min(118, Math.round(rowH * 1.15));
    const actualTableH = groupBarH + headerRowH + rowH * rowCount + footerRowH;

    const isWide15 = columns.length > 12;
    const cellFontSize = isWide15 ? Math.min(21, Math.round(rowH * 0.34)) : Math.min(24, Math.round(rowH * 0.38));
    const headerFontSize = isWide15 ? 18 : 21;
    const cellPadX = isWide15 ? 10 : 14;

    // テーブル外枠背景
    fillRoundRect(ctx, contentX, tableTopY, contentW, actualTableH, 12, PALETTE.cardWhite, PALETTE.borderStrong, 2);

    ctx.save();
    roundRectPath(ctx, contentX, tableTopY, contentW, actualTableH, 12);
    ctx.clip();

    // 4. 上部グループ見出し帯 (時間 / 時間帯実績 / 時間帯累計 / 比較対比)
    const groups = [];
    columns.forEach((col, idx) => {
      const gKey = col.key === 'hour' ? 'time' : (col.group || 'cmp');
      const prev = groups[groups.length - 1];
      if (prev && prev.key === gKey) {
        prev.w += colWidths[idx];
      } else {
        groups.push({ key: gKey, x: colXs[idx], w: colWidths[idx], startCol: idx });
      }
    });

    const groupMeta = {
      time: { label: '時間帯', bg: PALETTE.tableGroupHourBg, color: PALETTE.textMain },
      hour: { label: '時間帯別 実績', bg: PALETTE.tableHeaderBg, color: PALETTE.sales },
      cum: { label: '時間帯別 累計', bg: PALETTE.tableGroupCumBg, color: '#3730a3' },
      cmp: {
        label: isCompareView ? '対 分析データ対比' : '対 比較データ対比',
        bg: PALETTE.tableGroupCmpBg,
        color: '#92400e'
      }
    };

    groups.forEach((g) => {
      const gm = groupMeta[g.key] || groupMeta.hour;
      ctx.fillStyle = gm.bg;
      ctx.fillRect(g.x, tableTopY, g.w, groupBarH);
      drawFittedText(ctx, gm.label, g.x + g.w / 2, tableTopY + groupBarH / 2 + 1, g.w - 12, {
        size: 19, weight: '700', color: gm.color, align: 'center'
      });
    });

    // 5. 列ヘッダー行
    const headerY = tableTopY + groupBarH;
    ctx.fillStyle = PALETTE.tableHeaderBg;
    ctx.fillRect(contentX, headerY, contentW, headerRowH);

    columns.forEach((col, idx) => {
      const cx = colXs[idx];
      const cw = colWidths[idx];
      const isSorted = payload.sort && payload.sort.key === col.key;
      const sortMark = isSorted ? (payload.sort.direction === 'desc' ? ' ▼' : ' ▲') : '';
      const rawLabel = col.label + sortMark;

      // スペース区切りの2語見出し（「売上 比較比」等）は2段にして視認性を最大化
      const parts = col.label.split(' ');
      if (isWide15 && parts.length === 2) {
        drawFittedText(ctx, parts[0], cx + cw / 2, headerY + headerRowH * 0.34, cw - 10, {
          size: headerFontSize, weight: '700', color: PALETTE.textSub, align: 'center'
        });
        drawFittedText(ctx, parts[1] + sortMark, cx + cw / 2, headerY + headerRowH * 0.70, cw - 10, {
          size: headerFontSize - 1, weight: '700', color: PALETTE.textSub, align: 'center'
        });
      } else {
        drawFittedText(ctx, rawLabel, col.key === 'hour' ? (cx + cw / 2) : (cx + cw - cellPadX), headerY + headerRowH / 2, cw - cellPadX * 1.6, {
          size: headerFontSize,
          weight: '700',
          color: isSorted ? PALETTE.sales : PALETTE.textSub,
          align: col.key === 'hour' ? 'center' : 'right'
        });
      }
    });

    // ヘッダー下強罫線
    ctx.strokeStyle = PALETTE.borderStrong;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(contentX, tableTopY + groupBarH);
    ctx.lineTo(contentX + contentW, tableTopY + groupBarH);
    ctx.moveTo(contentX, headerY + headerRowH);
    ctx.lineTo(contentX + contentW, headerY + headerRowH);
    ctx.stroke();

    // ヒートマップ用列最大値
    const maxima = Object.create(null);
    columns.forEach((col) => {
      if (col.heat) {
        maxima[col.key] = currentDS.slots.reduce(
          (max, s) => (s.hasData && Fmt.isNum(s[col.key]) && s[col.key] > max ? s[col.key] : max),
          0
        );
      }
    });
    const peakSalesIndex = (currentDS.totals && currentDS.totals.peak && currentDS.totals.peak.sales)
      ? currentDS.totals.peak.sales.index
      : null;

    function calcCompareCellValue(slot, col, otherSlot) {
      if (!col.source) return slot[col.key];
      if (!otherSlot || !otherSlot.hasData || !slot.hasData) return null;
      return col.mode === 'ratio'
        ? Fmt.ratio(slot[col.source], otherSlot[col.source])
        : Fmt.pointDiff(slot[col.source], otherSlot[col.source]);
    }

    function formatCompareCell(val, col) {
      const text = col.mode === 'ratio' ? Fmt.ratioText(val) : Fmt.pointText(val);
      let color = PALETTE.textMuted;
      let weight = '600';
      if (Fmt.isNum(val)) {
        const delta = col.mode === 'ratio' ? val - 100 : val;
        const isGood = col.mode === 'ratio' ? delta > 0 : delta < 0;
        if (delta !== 0) {
          color = isGood ? PALETTE.upText : PALETTE.downText;
          weight = '700';
        }
      }
      return { text, color, weight };
    }

    // 6. データ行描画
    const bodyStartY = headerY + headerRowH;
    slotIndexes.forEach((slotIdx, visualRowIdx) => {
      const slot = currentDS.slots[slotIdx];
      if (!slot) return;
      const otherSlot = (otherDS && Array.isArray(otherDS.slots))
        ? otherDS.slots.find((s) => s.hour === slot.hour)
        : null;

      const ry = bodyStartY + visualRowIdx * rowH;

      // ゼブラ背景
      if (visualRowIdx % 2 === 1) {
        ctx.fillStyle = PALETTE.tableZebraBg;
        ctx.fillRect(contentX, ry, contentW, rowH);
      }

      const isPeakRow = slotIdx === peakSalesIndex;
      if (isPeakRow) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.06)';
        ctx.fillRect(contentX, ry, contentW, rowH);
      }

      columns.forEach((col, cIdx) => {
        const cx = colXs[cIdx];
        const cw = colWidths[cIdx];
        const midY = ry + rowH / 2;

        if (col.key === 'hour') {
          if (isPeakRow) {
            drawFittedText(ctx, slot.label, cx + cw * 0.34, midY, cw * 0.54, {
              size: cellFontSize, weight: '700', family: FONT_NUM, color: PALETTE.textMain, align: 'center'
            });
            drawBadge(ctx, 'PEAK', cx + cw * 0.60, midY, cw * 0.38, {
              fontSize: Math.max(11, cellFontSize - 7),
              height: Math.min(24, rowH * 0.42),
              padX: 6,
              radius: 5,
              bg: PALETTE.peakBg,
              border: PALETTE.peakBorder,
              color: PALETTE.peakText
            });
          } else {
            drawFittedText(ctx, slot.label, cx + cw / 2, midY, cw - 12, {
              size: cellFontSize,
              weight: '700',
              family: FONT_NUM,
              color: slot.hasData ? PALETTE.textMain : PALETTE.textInactive,
              align: 'center'
            });
          }
          return;
        }

        if (col.source) {
          // 比較列
          const cmpVal = calcCompareCellValue(slot, col, otherSlot);
          const formatted = formatCompareCell(cmpVal, col);
          drawFittedText(ctx, formatted.text, cx + cw - cellPadX, midY, cw - cellPadX * 1.7, {
            size: cellFontSize,
            weight: formatted.weight,
            family: FONT_NUM,
            color: slot.hasData ? formatted.color : PALETTE.textInactive,
            align: 'right'
          });
          return;
        }

        // 通常実績列 / 累計列
        const rawVal = slot.hasData ? slot[col.key] : null;
        if (col.heat && Fmt.isNum(rawVal) && rawVal > 0 && maxima[col.key] > 0) {
          const ratio = Math.min(1, Math.max(0, rawVal / maxima[col.key]));
          const rgb = HEAT_RGB[col.heat] || HEAT_RGB.sales;
          const barW = Math.round((cw - 6) * ratio);
          ctx.fillStyle = 'rgba(' + rgb + ', 0.13)';
          ctx.fillRect(cx + cw - 3 - barW, ry + 4, barW, rowH - 8);
        }

        const displayStr = typeof col.format === 'function' ? col.format(rawVal) : String(rawVal ?? Fmt.EMPTY);
        const isCum = col.group === 'cum';
        let textColor = slot.hasData ? (isCum ? PALETTE.textSub : PALETTE.textMain) : PALETTE.textInactive;
        if (slot.hasData && col.key === 'sales') textColor = PALETTE.sales;

        drawFittedText(ctx, displayStr, cx + cw - cellPadX, midY, cw - cellPadX * 1.7, {
          size: cellFontSize,
          weight: col.key === 'sales' ? '700' : (isCum ? '500' : '600'),
          family: FONT_NUM,
          color: textColor,
          align: 'right'
        });
      });

      // 行下罫線
      ctx.strokeStyle = PALETTE.borderSubtle;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(contentX, ry + rowH);
      ctx.lineTo(contentX + contentW, ry + rowH);
      ctx.stroke();
    });

    // 7. フッター合計（平均）行描画（現時間帯累計対比ロジック完全一致）
    const footerY = bodyStartY + slotIndexes.length * rowH;
    ctx.fillStyle = PALETTE.tableFooterBg;
    ctx.fillRect(contentX, footerY, contentW, footerRowH);

    ctx.strokeStyle = PALETTE.borderStrong;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(contentX, footerY);
    ctx.lineTo(contentX + contentW, footerY);
    ctx.stroke();

    const t = currentDS.totals;
    const lastActive = currentDS.slots.filter((s) => s.hasData).pop();
    const totalsByKey = {
      sales: t.sales,
      customers: t.customers,
      items: t.items,
      discount: t.discount,
      discountRate: t.discountRate,
      cumSales: t.sales ?? (lastActive ? lastActive.cumSales : null),
      cumCustomers: t.customers ?? (lastActive ? lastActive.cumCustomers : null),
      cumItems: t.items ?? (lastActive ? lastActive.cumItems : null),
      cumDiscount: t.discount ?? (lastActive ? lastActive.cumDiscount : null),
      cumDiscountRate: t.discountRate ?? (lastActive ? lastActive.cumDiscountRate : null)
    };

    const cumKeyMap = {
      sales: 'cumSales',
      customers: 'cumCustomers',
      items: 'cumItems',
      discountRate: 'cumDiscountRate'
    };
    const tCutoff = payload.tableCutoffContext || { curSlot: null, cmpSlot: null };

    columns.forEach((col, cIdx) => {
      const cx = colXs[cIdx];
      const cw = colWidths[cIdx];
      const midY = footerY + footerRowH / 2;

      if (col.key === 'hour') {
        drawFittedText(ctx, isAvg ? '平均' : '合計', cx + cw / 2, midY, cw - 12, {
          size: cellFontSize + 1, weight: '700', color: PALETTE.textMain, align: 'center'
        });
        return;
      }

      if (col.source && otherDS) {
        let cmpVal = null;
        const cumKey = cumKeyMap[col.source];
        const cTotals = otherDS.totals;
        if (col.mode === 'ratio' && cumKey && tCutoff.curSlot && tCutoff.cmpSlot &&
            Fmt.isNum(tCutoff.curSlot[cumKey]) && Fmt.isNum(tCutoff.cmpSlot[cumKey])) {
          cmpVal = Fmt.ratio(tCutoff.curSlot[cumKey], tCutoff.cmpSlot[cumKey]);
        } else if (col.mode === 'point' && cumKey && tCutoff.curSlot && tCutoff.cmpSlot &&
            Fmt.isNum(tCutoff.curSlot[cumKey]) && Fmt.isNum(tCutoff.cmpSlot[cumKey])) {
          cmpVal = Fmt.pointDiff(tCutoff.curSlot[cumKey], tCutoff.cmpSlot[cumKey]);
        } else {
          cmpVal = col.mode === 'ratio'
            ? Fmt.ratio(t[col.source], cTotals[col.source])
            : Fmt.pointDiff(t[col.source], cTotals[col.source]);
        }
        const formatted = formatCompareCell(cmpVal, col);
        drawFittedText(ctx, formatted.text, cx + cw - cellPadX, midY, cw - cellPadX * 1.7, {
          size: cellFontSize + 1,
          weight: '700',
          family: FONT_NUM,
          color: formatted.color,
          align: 'right'
        });
        return;
      }

      const fVal = totalsByKey[col.key];
      const fStr = typeof col.format === 'function' ? col.format(fVal) : String(fVal ?? Fmt.EMPTY);
      drawFittedText(ctx, fStr, cx + cw - cellPadX, midY, cw - cellPadX * 1.7, {
        size: cellFontSize + 1,
        weight: '700',
        family: FONT_NUM,
        color: col.key === 'sales' ? PALETTE.sales : PALETTE.textMain,
        align: 'right'
      });
    });

    // 8. 縦罫線（通常列境界とグループ境界の強調線）
    for (let i = 1; i < columns.length; i++) {
      const prevGroup = columns[i - 1].key === 'hour' ? 'time' : (columns[i - 1].group || 'cmp');
      const curGroup = columns[i].key === 'hour' ? 'time' : (columns[i].group || 'cmp');
      const isGroupBoundary = prevGroup !== curGroup;

      ctx.strokeStyle = isGroupBoundary ? PALETTE.borderStrong : PALETTE.borderSubtle;
      ctx.lineWidth = isGroupBoundary ? 2.2 : 1.1;
      ctx.beginPath();
      ctx.moveTo(colXs[i], isGroupBoundary ? tableTopY : headerY);
      ctx.lineTo(colXs[i], tableTopY + actualTableH);
      ctx.stroke();
    }

    ctx.restore();

    // 下部注記
    const noteY = tableTopY + actualTableH + 26;
    const noteStr = otherDS
      ? '※比較対比の合計行は、分析データの最終実績時間帯までの時間帯累計同士で対比しています。'
      : '※金額・客数・打数・値引・値引率セル内の淡色バーは各列のピーク時間帯に対する相対比率を示します。';
    drawFittedText(ctx, noteStr, contentX + 4, noteY, contentW - 8, {
      size: 17, weight: '500', color: PALETTE.textMuted
    });

    return canvas;
  }

  // ===========================================================================
  // Blob 変換・安全な2ファイル連続ダウンロード
  // ===========================================================================

  function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error('PNG画像データの生成に失敗しました。'));
            return;
          }
          resolve(blob);
        }, 'image/png', 1.0);
      } catch (err) {
        reject(err);
      }
    });
  }

  function triggerBlobDownload(blob, safeFileName) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeFileName;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, URL_REVOKE_DELAY_MS);
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * 1枚目（A4横：KPIカード＋グラフ）と2枚目（A4縦：全列・全行時間帯推移表）を生成し連続保存する
   * @param {object} payload
   * @returns {Promise<{ chartFileName: string, tableFileName: string }>}
   */
  async function exportA4ReportPages(payload) {
    if (!payload || (!payload.primary && !payload.compare)) {
      throw new Error('保存対象のデータがありません。');
    }

    const page1Canvas = buildPage1Canvas(payload);
    const page2Canvas = buildPage2Canvas(payload);

    // 両方のPNG Blob生成が正常完了したことを検証してからダウンロードを開始する（Fail-Closed）
    const [blob1, blob2] = await Promise.all([
      canvasToBlob(page1Canvas),
      canvasToBlob(page2Canvas)
    ]);

    const baseName = cleanText(payload.baseFileName || '時間帯別売上', 85)
      .replace(/\.png$/i, '');
    const chartFileName = baseName + '_1_グラフ.png';
    const tableFileName = baseName + '_2_時間帯推移表.png';

    triggerBlobDownload(blob1, chartFileName);
    await delay(SECOND_DOWNLOAD_DELAY_MS);
    triggerBlobDownload(blob2, tableFileName);

    return { chartFileName, tableFileName };
  }

  global.HourlyExporter = Object.freeze({
    A4_LANDSCAPE_W,
    A4_LANDSCAPE_H,
    A4_PORTRAIT_W,
    A4_PORTRAIT_H,
    buildPage1Canvas,
    buildPage2Canvas,
    exportA4ReportPages
  });
})(window);
