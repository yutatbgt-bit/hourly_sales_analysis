/**
 * chart.js
 * Chart.js による時間帯別グラフ描画モジュール。
 *
 * - メイン複合グラフ: 売上(棒) / 客数・打数・値引率(折れ線) / 値引金額(棒・任意)
 * - 比較データは同系色の淡色・破線で重ね描き
 * - 累計値はグラフ化せず、カスタムツールチップ (DOM API のみで構築) に表示
 * - KPI カード用スパークライン
 */
(function (global) {
  'use strict';

  const Fmt = global.Fmt;

  /** 指標定義。色は CSS 変数から取得してテーマ切替に追従させる */
  const METRICS = Object.freeze({
    sales:        { label: '売上',     type: 'bar',  axis: 'ySales',     colorVar: '--accent-blue',   pointStyle: 'rect',     order: 10 },
    discount:     { label: '値引金額', type: 'bar',  axis: 'ySales',     colorVar: '--accent-amber',  pointStyle: 'rect',     order: 11 },
    customers:    { label: '客数',     type: 'line', axis: 'yCustomers', colorVar: '--accent-green',  pointStyle: 'circle',   order: 2 },
    items:        { label: '打数',     type: 'line', axis: 'yItems',     colorVar: '--accent-purple', pointStyle: 'triangle', order: 3 },
    discountRate: { label: '値引率',   type: 'line', axis: 'yRate',      colorVar: '--accent-rose',   pointStyle: 'rectRot',  order: 1 }
  });

  const METRIC_ORDER = Object.freeze(['sales', 'discount', 'customers', 'items', 'discountRate']);
  const FONT_NUM = "'Outfit', 'Inter', sans-serif";
  const TOOLTIP_OFFSET_X = 28;
  const TOOLTIP_OFFSET_Y = 18;
  const EXPORT_HEADER_PX = 64;

  let mainChart = null;
  const sparkCharts = new Map();

  /** ツールチップ・ハイライト・スケール固定用に描画中のデータを保持 */
  const renderState = {
    primary: null,
    compare: null,
    hours: [],
    tooltipElement: null,
    lastTooltipKey: null,
    highlightIndex: null,
    onIndexHover: null,
    scaleLimits: {
      sales: null,
      discount: null,
      customers: null,
      items: null,
      discountRate: null
    }
  };

  // ---------------------------------------------------------------------------
  // テーマ
  // ---------------------------------------------------------------------------

  function readTheme() {
    const styles = getComputedStyle(document.documentElement);
    const v = (name) => styles.getPropertyValue(name).trim();
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const colors = {};
    METRIC_ORDER.forEach((key) => { colors[key] = v(METRICS[key].colorVar); });
    return {
      isLight,
      colors,
      textMuted: v('--text-muted'),
      textMain: v('--text-main'),
      primary: v('--primary'),
      bg: isLight ? '#ffffff' : v('--bg-color'),
      grid: isLight ? 'rgba(15, 23, 42, 0.07)' : 'rgba(255, 255, 255, 0.06)',
      pointBorder: isLight ? '#ffffff' : '#070d19',
      highlight: isLight ? 'rgba(180, 83, 9, 0.08)' : 'rgba(212, 175, 55, 0.09)'
    };
  }

  /** #rrggbb → rgba(r,g,b,a) */
  function withAlpha(hex, alpha) {
    const match = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!match) return hex;
    const int = parseInt(match[1], 16);
    return 'rgba(' + ((int >> 16) & 255) + ', ' + ((int >> 8) & 255) + ', ' + (int & 255) + ', ' + alpha + ')';
  }

  // ---------------------------------------------------------------------------
  // データセット生成
  // ---------------------------------------------------------------------------

  function buildDataset(metricKey, dataSet, series, theme, visible, hasBoth, targetHours) {
    const def = METRICS[metricKey];
    const color = theme.colors[metricKey];
    const isCompare = series === 'compare';
    const slotByHour = new Map();
    if (dataSet && Array.isArray(dataSet.slots)) {
      dataSet.slots.forEach((slot) => {
        if (slot && Number.isInteger(slot.hour)) slotByHour.set(slot.hour, slot);
      });
    }
    const values = Array.isArray(targetHours) && targetHours.length > 0
      ? targetHours.map((h) => {
          const slot = slotByHour.get(h);
          return (slot && slot.hasData) ? slot[metricKey] : null;
        })
      : dataSet.slots.map((slot) => (slot.hasData ? slot[metricKey] : null));
    const seriesSuffix = hasBoth ? (isCompare ? '（比較）' : '（分析）') : (isCompare ? '（比較）' : '');

    const isBarWithBoth = (def.type === 'bar' && hasBoth);
    const common = {
      label: def.label + seriesSuffix,
      data: values,
      yAxisID: def.axis,
      // 分析・比較の両方が存在する場合、棒グラフは2本並びの幅・位置を固定するため hidden は常に false とし、色で表示切替を行う
      hidden: isBarWithBoth ? false : !visible,
      metricKey,
      series,
      pointStyle: def.pointStyle,
      _customHidden: !visible
    };

    if (def.type === 'bar') {
      const barAlpha = isCompare ? (hasBoth ? 0.18 : 0.34) : (metricKey === 'sales' ? 0.62 : 0.55);
      const hoverAlpha = isCompare ? (hasBoth ? 0.32 : 0.52) : 0.85;
      const borderAlpha = isCompare ? (hasBoth ? 0.6 : 0.85) : 1;
      const bg = withAlpha(color, barAlpha);
      const hoverBg = withAlpha(color, hoverAlpha);
      const border = withAlpha(color, borderAlpha);

      common._origColors = {
        backgroundColor: bg,
        hoverBackgroundColor: hoverBg,
        borderColor: border
      };

      const isActuallyVisible = isBarWithBoth ? visible : true;
      return Object.assign(common, {
        type: 'bar',
        backgroundColor: isActuallyVisible ? bg : 'transparent',
        hoverBackgroundColor: isActuallyVisible ? hoverBg : 'transparent',
        borderColor: isActuallyVisible ? border : 'transparent',
        borderWidth: isCompare ? { top: 1.5, left: 1, right: 1, bottom: 0 } : 1.5,
        borderDash: isCompare ? [4, 3] : [],
        borderRadius: { topLeft: 5, topRight: 5 },
        borderSkipped: 'bottom',
        barPercentage: hasBoth ? 0.92 : (metricKey === 'sales' ? 0.68 : 0.4),
        categoryPercentage: 0.78,
        order: def.order + (isCompare ? 1 : 0)
      });
    }

    const lineAlpha = isCompare ? (hasBoth ? 0.55 : 0.82) : 1;
    const lineColor = isCompare ? withAlpha(color, lineAlpha) : color;
    return Object.assign(common, {
      type: 'line',
      borderColor: lineColor,
      backgroundColor: lineColor,
      borderWidth: isCompare ? (hasBoth ? 1.8 : 2.2) : 2.8,
      borderDash: isCompare ? [6, 5] : [],
      pointRadius: isCompare ? (hasBoth ? 2.5 : 3.2) : 4,
      pointHoverRadius: isCompare ? 5.5 : 7.5,
      pointBackgroundColor: lineColor,
      pointBorderColor: theme.pointBorder,
      pointBorderWidth: isCompare ? 1.2 : 2,
      tension: 0.3,
      // 欠損(営業時間外)は線を繋がず途切れさせ、0 との誤認を防ぐ
      spanGaps: false,
      order: def.order + (isCompare ? 5 : 0)
    });
  }

  /**
   * 棒グラフや折れ線の上に無駄な空白を作らないよう、
   * 最大値よりわずか数パーセント（約2%〜5%）だけ上回る最小のキリの良い上限値を計算する。
   * @param {number} rawMax 実データの最大値
   * @param {number} minUnit 最小単位（売上は1000、客数・打数は1、値引率は0.5）
   * @returns {number|undefined}
   */
  function computeTightMax(rawMax, minUnit) {
    if (!Fmt.isNum(rawMax) || rawMax <= 0) return undefined;
    const unit = minUnit || 1;
    if (rawMax <= unit) return unit;

    // 余白をわずか約2.5%に抑える目標値
    const target = rawMax * 1.025;
    const exp = Math.floor(Math.log10(target));
    // 桁に応じた刻み幅候補（1, 2, 2.5, 5 × 10^(exp-1)）
    const base = Math.max(unit, Math.pow(10, Math.max(0, exp - 1)));
    const candidateSteps = [
      base,
      base * 2,
      base * 2.5,
      base * 5,
      base * 10
    ].filter((s) => s >= unit);

    let bestMax = Math.ceil(target / base) * base;
    for (let i = 0; i < candidateSteps.length; i++) {
      const step = candidateSteps[i];
      const candidate = Math.ceil(target / step) * step;
      if (candidate >= rawMax * 1.015 && candidate < bestMax) {
        bestMax = candidate;
      }
    }

    if (bestMax <= rawMax) {
      bestMax += unit;
    }
    return bestMax;
  }

  function resolveCurrentScaleLimit(chart) {
    if (!chart || !chart.data) return renderState.scaleLimits.sales || undefined;

    let isSalesActive = false;
    let isDiscountActive = false;
    chart.data.datasets.forEach((ds, idx) => {
      if (!isDatasetActive(chart, idx)) return;
      if (ds.metricKey === 'sales') isSalesActive = true;
      if (ds.metricKey === 'discount') isDiscountActive = true;
    });

    // 売上（分析・比較のいずれか）が表示中なら、両方表示時の最適な売上メモリ幅で固定
    if (isSalesActive) {
      return renderState.scaleLimits.sales || undefined;
    }
    // 売上が非表示で、値引金額が表示中なら、値引金額に合わせた最適幅に随時調整
    if (isDiscountActive) {
      return renderState.scaleLimits.discount || undefined;
    }
    return renderState.scaleLimits.sales || undefined;
  }

  function syncScaleTitleAndMax(chart) {
    if (!chart || !chart.options || !chart.options.scales || !chart.options.scales.ySales) return;
    const targetMax = resolveCurrentScaleLimit(chart);
    const yScale = chart.options.scales.ySales;
    yScale.max = targetMax;

    let isSalesActive = false;
    let isDiscountActive = false;
    chart.data.datasets.forEach((ds, idx) => {
      if (!isDatasetActive(chart, idx)) return;
      if (ds.metricKey === 'sales') isSalesActive = true;
      if (ds.metricKey === 'discount') isDiscountActive = true;
    });

    const isYenUnit = (!isSalesActive && isDiscountActive);
    const theme = readTheme();
    const axisColor = isYenUnit ? theme.colors.discount : theme.colors.sales;

    if (yScale.title) {
      yScale.title.text = isYenUnit ? '値引金額 (円)' : '売上 / 値引 (千円)';
      yScale.title.color = axisColor;
    }

    if (yScale.ticks) {
      yScale.ticks.color = axisColor;
      yScale.ticks.callback = (val) => {
        if (!Fmt.isNum(val)) return '';
        return isYenUnit
          ? Number(Math.round(val)).toLocaleString()
          : Number(Math.round(val / 1000)).toLocaleString();
      };
    }
  }

  function buildScales(theme, targetSalesMax, isYenUnit) {
    const tickFont = { family: FONT_NUM, size: 11 };
    const axisTitle = (text, color) => ({ display: true, text, color, font: { size: 12, weight: '600' } });
    const axisColor = isYenUnit ? theme.colors.discount : theme.colors.sales;

    const ySalesConfig = {
      type: 'linear',
      position: 'left',
      beginAtZero: true,
      display: 'auto',
      title: axisTitle(isYenUnit ? '値引金額 (円)' : '売上 / 値引 (千円)', axisColor),
      ticks: {
        color: axisColor,
        font: tickFont,
        callback: (val) => {
          if (!Fmt.isNum(val)) return '';
          return isYenUnit
            ? Number(Math.round(val)).toLocaleString()
            : Number(Math.round(val / 1000)).toLocaleString();
        }
      },
      grid: { color: theme.grid }
    };
    if (targetSalesMax !== undefined && targetSalesMax !== null) {
      ySalesConfig.max = targetSalesMax;
    }

    const yCustomersConfig = {
      type: 'linear',
      position: 'right',
      beginAtZero: true,
      display: 'auto',
      title: axisTitle('客数 (人)', theme.colors.customers),
      ticks: { color: theme.colors.customers, font: tickFont, callback: (val) => Fmt.integer(val) },
      grid: { drawOnChartArea: false }
    };
    if (renderState.scaleLimits.customers) {
      yCustomersConfig.max = renderState.scaleLimits.customers;
    }

    const yItemsConfig = {
      type: 'linear',
      position: 'right',
      beginAtZero: true,
      display: 'auto',
      title: axisTitle('打数 (打数)', theme.colors.items),
      ticks: { color: theme.colors.items, font: tickFont, callback: (val) => Fmt.integer(val) },
      grid: { drawOnChartArea: false }
    };
    if (renderState.scaleLimits.items) {
      yItemsConfig.max = renderState.scaleLimits.items;
    }

    const yRateConfig = {
      type: 'linear',
      position: 'right',
      beginAtZero: true,
      display: 'auto',
      title: axisTitle('値引率 (%)', theme.colors.discountRate),
      ticks: { color: theme.colors.discountRate, font: tickFont, callback: (val) => Number(val).toFixed(1) + '%' },
      grid: { drawOnChartArea: false }
    };
    if (renderState.scaleLimits.discountRate) {
      yRateConfig.max = renderState.scaleLimits.discountRate;
    }

    return {
      x: {
        grid: { display: false },
        ticks: { color: theme.textMuted, font: { family: FONT_NUM, size: 12, weight: '600' } },
        title: axisTitle('時間帯', theme.textMuted)
      },
      ySales: ySalesConfig,
      yCustomers: yCustomersConfig,
      yItems: yItemsConfig,
      yRate: yRateConfig
    };
  }


  /** ホバー中 / 表と連動中の時間帯を縦帯でハイライトするプラグイン */
  function createHighlightPlugin(theme) {
    return {
      id: 'hourHighlight',
      beforeDatasetsDraw(chart) {
        const index = renderState.highlightIndex;
        if (index === null || index === undefined) return;
        const xScale = chart.scales.x;
        const area = chart.chartArea;
        const slotWidth = area.width / chart.data.labels.length;
        const centerX = xScale.getPixelForValue(index);
        const ctx = chart.ctx;
        ctx.save();
        ctx.fillStyle = theme.highlight;
        ctx.fillRect(centerX - slotWidth / 2, area.top, slotWidth, area.bottom - area.top);
        ctx.restore();
      }
    };
  }

  // ---------------------------------------------------------------------------
  // カスタムツールチップ (DOM API のみ。innerHTML 不使用)
  // ---------------------------------------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /**
   * @param {'up'|'down'|null} goodDirection 比較で「増加が良い」なら 'up'
   */
  function diffNode(text, numericDiff, goodDirection) {
    const node = el('span', 'tip-diff', text);
    if (Fmt.isNum(numericDiff) && numericDiff !== 0 && goodDirection) {
      const isUp = numericDiff > 0;
      const isGood = goodDirection === 'up' ? isUp : !isUp;
      node.classList.add(isGood ? 'text-diff-up' : 'text-diff-down');
    } else {
      node.classList.add('text-diff-neutral');
    }
    return node;
  }

  function tipRow(dotClass, label, valueText, diff) {
    const row = el('div', 'tip-row');
    row.appendChild(el('span', 'tip-dot ' + dotClass));
    row.appendChild(el('span', 'tip-label', label));
    row.appendChild(el('span', 'tip-value', valueText));
    row.appendChild(diff || el('span', 'tip-diff'));
    return row;
  }

  function buildTooltipContent(index, targetSeries) {
    const isCompare = (targetSeries === 'compare' && Boolean(renderState.compare)) ||
      (!renderState.primary && Boolean(renderState.compare));
    const activeDS = isCompare ? renderState.compare : renderState.primary;
    const baselineDS = isCompare ? renderState.primary : renderState.compare;
    const fragment = document.createDocumentFragment();
    if (!activeDS || !Array.isArray(activeDS.slots)) return fragment;

    const targetHour = (Array.isArray(renderState.hours) && renderState.hours[index] !== undefined)
      ? renderState.hours[index]
      : null;
    const activeSlot = targetHour !== null
      ? (activeDS.slots.find((s) => s.hour === targetHour) || { hour: targetHour, label: String(targetHour).padStart(2, '0') + ':00', hasData: false })
      : activeDS.slots[index];
    if (!activeSlot) return fragment;
    const baselineSlot = baselineDS
      ? (targetHour !== null ? baselineDS.slots.find((s) => s.hour === targetHour) : baselineDS.slots[index])
      : null;

    const title = el('div', 'tip-title');
    const titleLeft = el('div', 'tip-title-left');

    if (renderState.compare) {
      const badgeClass = isCompare ? 'tip-badge-compare' : 'tip-badge-main';
      const badgeText = isCompare ? '比較データ' : '分析データ';
      titleLeft.appendChild(el('span', 'tip-series-badge ' + badgeClass, badgeText));
    }
    titleLeft.appendChild(el('span', null, activeSlot.label + ' 台'));
    title.appendChild(titleLeft);

    title.appendChild(el('span', 'tip-title-sub', activeDS.meta.dateLabel + ' ' + activeDS.meta.storeName));
    fragment.appendChild(title);

    if (!activeSlot.hasData) {
      fragment.appendChild(el('div', 'tip-label', 'この時間帯のデータはありません（営業時間外）'));
      return fragment;
    }

    const hasBase = Boolean(baselineSlot && baselineSlot.hasData);
    const ratioDiff = (key, goodDirection = 'up') => {
      if (!hasBase) return null;
      const r = Fmt.ratio(activeSlot[key], baselineSlot[key]);
      const prefix = isCompare ? '分析比 ' : '比較比 ';
      return diffNode(prefix + Fmt.ratioText(r), Fmt.isNum(r) ? r - 100 : null, goodDirection);
    };
    const rateDiff = (key) => {
      if (!hasBase) return null;
      const d = Fmt.pointDiff(activeSlot[key], baselineSlot[key]);
      const prefix = isCompare ? '分析差 ' : '比較差 ';
      return diffNode(prefix + Fmt.pointText(d), d, 'down');
    };

    const sectionTitle = hasBase
      ? (isCompare ? '時間帯実績（右: 対 分析比）' : '時間帯実績（右: 対 比較比）')
      : '時間帯実績';
    fragment.appendChild(el('div', 'tip-section-label', sectionTitle));
    fragment.appendChild(tipRow('dot-sales', '売上', Fmt.yen(activeSlot.sales), ratioDiff('sales')));
    fragment.appendChild(tipRow('dot-customers', '客数', Fmt.integer(activeSlot.customers, ' 人'), ratioDiff('customers')));
    fragment.appendChild(tipRow('dot-items', '打数', Fmt.integer(activeSlot.items, ' 打数'), ratioDiff('items')));
    fragment.appendChild(tipRow('dot-discount-rate', '値引率', Fmt.percent(activeSlot.discountRate), rateDiff('discountRate')));
    fragment.appendChild(tipRow('dot-discount', '値引金額', Fmt.yen(activeSlot.discount), ratioDiff('discount', 'down')));
    fragment.appendChild(tipRow('dot-derived', '客単価', Fmt.yen(activeSlot.avgSpend), ratioDiff('avgSpend')));
    fragment.appendChild(tipRow('dot-derived', '一品単価', Fmt.yen(activeSlot.avgItemPrice), ratioDiff('avgItemPrice')));

    const firstLabel = activeDS.totals.firstLabel || activeSlot.label;
    fragment.appendChild(el('div', 'tip-section-label', '累計（' + firstLabel + ' 〜 ' + activeSlot.label + ' 台）'));
    fragment.appendChild(tipRow('dot-cum', '売上累計', Fmt.yen(activeSlot.cumSales), ratioDiff('cumSales')));
    fragment.appendChild(tipRow('dot-cum', '客数累計', Fmt.integer(activeSlot.cumCustomers, ' 人'), ratioDiff('cumCustomers')));
    fragment.appendChild(tipRow('dot-cum', '打数累計', Fmt.integer(activeSlot.cumItems, ' 打数'), ratioDiff('cumItems')));
    fragment.appendChild(tipRow('dot-cum', '値引累計', Fmt.yen(activeSlot.cumDiscount), ratioDiff('cumDiscount', 'down')));
    fragment.appendChild(tipRow('dot-cum', '値引累計率', Fmt.percent(activeSlot.cumDiscountRate), rateDiff('cumDiscountRate')));

    if (baselineDS && !hasBase) {
      fragment.appendChild(el('div', 'tip-section-label', (isCompare ? '分析データ' : '比較データ') + ': この時間帯のデータなし'));
    }
    return fragment;
  }

  function hideTooltip() {
    const tip = renderState.tooltipElement;
    if (!tip) return;
    tip.classList.remove('visible');
    tip.setAttribute('aria-hidden', 'true');
    renderState.lastTooltipKey = null;
  }

  /** データセットが有効かつ表示状態か判定する (透明化された棒グラフも非アクティブと判定) */
  function isDatasetActive(chart, datasetIndex) {
    if (!chart || !chart.data || !chart.data.datasets[datasetIndex]) return false;
    const dataset = chart.data.datasets[datasetIndex];
    if (dataset._customHidden) return false;
    return chart.isDatasetVisible(datasetIndex);
  }

  /**
   * 指定座標 (mouseX, mouseY) に存在する棒グラフ要素を厳密に検出する。
   * 条件:
   * 1. Y軸の0メモリ(0軸)から下から1メモリ目(第1目盛線)の間のみ反応 (firstTickY <= mouseY <= zeroY)
   *    ※ 1メモリ目より上の領域(グラフ上部・中腹)では完全に反応を遮断
   * 2. 分析データまたは比較データの棒グラフの幅内かつバー内であること
   */
  function getBarAtCoords(chart, mouseX, mouseY) {
    if (!chart || !chart.chartArea) return null;
    const area = chart.chartArea;
    if (mouseX < area.left || mouseX > area.right || mouseY < area.top || mouseY > area.bottom) {
      return null;
    }

    // Y軸 (ySales) の 0 軸および「下から1メモリ目」の Y 座標を取得
    const yScale = chart.scales.ySales;
    if (!yScale) return null;

    const zeroY = yScale.getPixelForValue(0);

    // 0 より大きい最小の目盛り値 (下から1メモリ目) を特定
    let firstTickValue = null;
    if (Array.isArray(yScale.ticks)) {
      for (let i = 0; i < yScale.ticks.length; i++) {
        const val = yScale.ticks[i].value;
        if (Fmt.isNum(val) && val > 0) {
          if (firstTickValue === null || val < firstTickValue) {
            firstTickValue = val;
          }
        }
      }
    }
    const firstTickY = firstTickValue !== null
      ? yScale.getPixelForValue(firstTickValue)
      : (area.bottom - (area.bottom - area.top) / 7);

    // Canvas の Y 座標は画面上が小さく画面下が大きいため、
    // 「0メモリから1メモリ目の間」は firstTickY <= mouseY <= zeroY となる
    // 1メモリ目より上 (mouseY < firstTickY) は完全に無効化
    if (mouseY < firstTickY || mouseY > zeroY + 4) {
      return null;
    }

    for (let datasetIndex = 0; datasetIndex < chart.data.datasets.length; datasetIndex++) {
      if (!isDatasetActive(chart, datasetIndex)) continue;
      const dataset = chart.data.datasets[datasetIndex];
      if (dataset.type !== 'bar') continue;

      const meta = chart.getDatasetMeta(datasetIndex);
      if (!meta || meta.hidden) continue;

      for (let index = 0; index < meta.data.length; index++) {
        const bar = meta.data[index];
        if (bar && typeof bar.inRange === 'function' && bar.inRange(mouseX, mouseY)) {
          return {
            datasetIndex,
            index,
            series: dataset.series || 'main',
            element: bar
          };
        }
      }
    }
    return null;
  }

  /**
   * ツールチップの内容構築と位置決めを行う。
   * カーソルの斜め右上（右端付近では左上）に十分な余白を空けて表示し、操作と視認性を向上させる。
   * @param {number} index 時間帯スロットインデックス
   * @param {'main'|'compare'} targetSeries 対象系列
   * @param {number} cursorX カーソルのCanvas内X座標
   * @param {number} cursorY カーソルのCanvas内Y座標
   */
  function positionAndShowTooltip(index, targetSeries, cursorX, cursorY) {
    const tip = renderState.tooltipElement;
    if (!tip || (!renderState.primary && !renderState.compare)) return;

    const cacheKey = index + '_' + targetSeries;
    if (renderState.lastTooltipKey !== cacheKey) {
      tip.replaceChildren(buildTooltipContent(index, targetSeries));
      renderState.lastTooltipKey = cacheKey;
    }

    const wrapper = tip.parentElement;
    if (!wrapper) return;

    const wrapperW = wrapper.clientWidth;
    const wrapperH = wrapper.clientHeight;
    const tipW = tip.offsetWidth;
    const tipH = tip.offsetHeight;

    // 水平方向 (X): カーソルから横に離す (デフォルトは右側)
    let x = cursorX + TOOLTIP_OFFSET_X;
    // 右端をはみ出す場合はカーソルより左側へ離して表示
    if (x + tipW > wrapperW - 12) {
      x = cursorX - tipW - TOOLTIP_OFFSET_X;
    }
    // 左端のはみ出し防止
    if (x < 8) {
      x = Math.max(8, Math.min(x, wrapperW - tipW - 8));
    }

    // 垂直方向 (Y): 合わせたカーソルの「もう少し右上、または左上」
    // ツールチップの下部がカーソルより上に位置するように配置
    let y = cursorY - tipH - TOOLTIP_OFFSET_Y;

    // 上端をはみ出す場合（カーソルがグラフ上部にある場合）
    if (y < 8) {
      y = 8;
    }
    // 下端のはみ出し防止
    if (y + tipH > wrapperH - 8) {
      y = Math.max(8, wrapperH - tipH - 8);
    }

    tip.style.setProperty('--tip-x', Math.round(x) + 'px');
    tip.style.setProperty('--tip-y', Math.round(y) + 'px');
    tip.classList.add('visible');
    tip.setAttribute('aria-hidden', 'false');
  }

  function handleCanvasMouseMove(event) {
    if (!mainChart) return;
    const canvas = mainChart.canvas;
    const rect = canvas.getBoundingClientRect();
    const mouseX = event.clientX - rect.left;
    const mouseY = event.clientY - rect.top;

    const hit = getBarAtCoords(mainChart, mouseX, mouseY);
    if (hit) {
      const isNewIndex = (renderState.highlightIndex !== hit.index);
      renderState.highlightIndex = hit.index;

      mainChart.setActiveElements([{ datasetIndex: hit.datasetIndex, index: hit.index }]);
      mainChart.draw();

      positionAndShowTooltip(hit.index, hit.series, mouseX, mouseY);

      if (isNewIndex && renderState.onIndexHover) {
        renderState.onIndexHover(hit.index);
      }
    } else {
      if (renderState.highlightIndex !== null) {
        renderState.highlightIndex = null;
        mainChart.setActiveElements([]);
        mainChart.draw();
        hideTooltip();
        if (renderState.onIndexHover) {
          renderState.onIndexHover(null);
        }
      }
    }
  }

  function handleCanvasLeave() {
    renderState.highlightIndex = null;
    hideTooltip();
    if (mainChart) {
      mainChart.setActiveElements([]);
      mainChart.draw();
    }
    if (renderState.onIndexHover) renderState.onIndexHover(null);
  }

  // ---------------------------------------------------------------------------
  // 公開 API
  // ---------------------------------------------------------------------------

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} tooltipElement
   * @param {object} primary  HourlyParser.parse の結果
   * @param {object|null} compare
   * @param {Record<string, boolean>} visibility 指標ごとの表示状態
   * @param {(index: number|null) => void} onIndexHover グラフ→表連動用
   */
  function renderMainChart(canvas, tooltipElement, primary, compare, visibility, onIndexHover) {
    if (!(canvas instanceof HTMLCanvasElement)) throw new TypeError('Canvas要素が不正です。');
    if (!primary && !compare) throw new TypeError('描画対象のデータがありません。');

    destroyMainChart();
    const theme = readTheme();
    renderState.primary = primary || null;
    renderState.compare = compare || null;
    renderState.tooltipElement = tooltipElement;
    renderState.onIndexHover = typeof onIndexHover === 'function' ? onIndexHover : null;
    renderState.highlightIndex = null;
    hideTooltip();

    // 全指標の最大値および表示対象時間帯レンジを走査
    let maxSales = 0;
    let maxDiscount = 0;
    let maxCustomers = 0;
    let maxItems = 0;
    let maxDiscountRate = 0;
    let minHour = Infinity;
    let maxHour = -Infinity;

    const scanDatasetMax = (ds) => {
      if (!ds || !Array.isArray(ds.slots)) return;
      for (let i = 0; i < ds.slots.length; i++) {
        const slot = ds.slots[i];
        if (!slot) continue;
        if (Number.isInteger(slot.hour)) {
          if (slot.hour < minHour) minHour = slot.hour;
          if (slot.hour > maxHour) maxHour = slot.hour;
        }
        if (slot.hasData) {
          if (Fmt.isNum(slot.sales) && slot.sales > maxSales) maxSales = slot.sales;
          if (Fmt.isNum(slot.discount) && slot.discount > maxDiscount) maxDiscount = slot.discount;
          if (Fmt.isNum(slot.customers) && slot.customers > maxCustomers) maxCustomers = slot.customers;
          if (Fmt.isNum(slot.items) && slot.items > maxItems) maxItems = slot.items;
          if (Fmt.isNum(slot.discountRate) && slot.discountRate > maxDiscountRate) maxDiscountRate = slot.discountRate;
        }
      }
    };
    scanDatasetMax(primary);
    scanDatasetMax(compare);

    const targetHours = [];
    if (Number.isFinite(minHour) && Number.isFinite(maxHour) && minHour <= maxHour) {
      for (let h = minHour; h <= maxHour; h++) targetHours.push(h);
    }
    renderState.hours = targetHours;

    renderState.scaleLimits = {
      sales: computeTightMax(maxSales, 1000),
      discount: computeTightMax(maxDiscount, 10),
      customers: computeTightMax(maxCustomers, 1),
      items: computeTightMax(maxItems, 1),
      discountRate: computeTightMax(maxDiscountRate, 0.5)
    };

    const hasPrimary = Boolean(primary);
    const hasCompare = Boolean(compare);
    const hasBoth = hasPrimary && hasCompare;
    const hasDiscountColumn = Boolean(
      (primary && primary.hasDiscountColumn) || (compare && compare.hasDiscountColumn)
    );
    const datasets = [];
    METRIC_ORDER.forEach((key) => {
      if (key === 'discount' && !hasDiscountColumn) return;
      const isSales = (key === 'sales');
      const mainVisible = isSales
        ? (visibility.sales !== false && visibility.salesMain !== false)
        : Boolean(visibility[key]);
      const compareVisible = isSales
        ? (visibility.salesCompare !== false)
        : Boolean(visibility[key]);

      if (hasPrimary) datasets.push(buildDataset(key, primary, 'main', theme, mainVisible, hasBoth, targetHours));
      if (hasCompare) datasets.push(buildDataset(key, compare, 'compare', theme, compareVisible, hasBoth, targetHours));
    });

    const initialSalesActive = (hasPrimary && visibility.sales !== false && visibility.salesMain !== false) ||
      (hasCompare && visibility.salesCompare !== false);
    const initialDiscountActive = hasDiscountColumn && Boolean(visibility.discount);
    const isYenUnit = (!initialSalesActive && initialDiscountActive);
    const initialTargetMax = initialSalesActive ? renderState.scaleLimits.sales : (initialDiscountActive ? renderState.scaleLimits.discount : renderState.scaleLimits.sales);

    const baseDS = primary || compare;
    const labels = targetHours.length > 0
      ? targetHours.map((h) => String(h).padStart(2, '0') + ':00')
      : baseDS.slots.map((s) => s.label);

    mainChart = new global.Chart(canvas, {
      type: 'bar',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 6, bottom: 0, left: 0, right: 0 } },
        animation: { duration: 650, easing: 'easeOutQuart' },
        events: ['resize'], // Chart.js 内蔵ホバーによる折れ線や余白の誤検知を遮断し、canvas イベントで棒グラフ上のみを厳格判定
        plugins: {
          legend: { display: false },
          tooltip: { enabled: false }
        },
        scales: buildScales(theme, initialTargetMax, isYenUnit)
      },
      plugins: [createHighlightPlugin(theme)]
    });

    canvas.addEventListener('mousemove', handleCanvasMouseMove);
    canvas.addEventListener('mouseleave', handleCanvasLeave);
    return mainChart;
  }

  /** 指標の表示切替 (series 指定時はその系列のみ、省略時は全系列を切り替える) */
  function setMetricVisibility(metricKey, visible, series) {
    if (!mainChart) return;
    mainChart.data.datasets.forEach((dataset, i) => {
      if (dataset.metricKey === metricKey) {
        if (!series || dataset.series === series) {
          dataset._customHidden = !visible;
          if (dataset.type === 'bar' && renderState.primary && renderState.compare) {
            // 分析・比較の両方が存在する場合、棒グラフの幅・位置を2本並びの状態で固定するため透明度で切り替える
            dataset.hidden = false;
            if (dataset._origColors) {
              dataset.backgroundColor = visible ? dataset._origColors.backgroundColor : 'transparent';
              dataset.hoverBackgroundColor = visible ? dataset._origColors.hoverBackgroundColor : 'transparent';
              dataset.borderColor = visible ? dataset._origColors.borderColor : 'transparent';
            }
          } else {
            mainChart.setDatasetVisibility(i, visible);
          }
        }
      }
    });

    // 表示状態に応じて売上メモリ幅（または値引金額幅）を動的に同期
    syncScaleTitleAndMax(mainChart);
    mainChart.update();
  }

  /** 表の行ホバーからグラフの該当時間帯をハイライトし、ツールチップを表示する */
  function highlightIndex(index) {
    if (!mainChart) return;
    renderState.highlightIndex = index;
    if (index === null || index === undefined) {
      mainChart.setActiveElements([]);
      mainChart.draw();
      hideTooltip();
      return;
    }
    const active = [];
    let barEl = null;
    let barSeries = null;
    mainChart.data.datasets.forEach((dataset, datasetIndex) => {
      if (isDatasetActive(mainChart, datasetIndex) && dataset.data[index] !== null) {
        active.push({ datasetIndex, index });
        if (!barEl && dataset.type === 'bar') {
          const meta = mainChart.getDatasetMeta(datasetIndex);
          if (meta && meta.data && meta.data[index]) {
            barEl = meta.data[index];
            barSeries = dataset.series || 'main';
          }
        }
      }
    });

    mainChart.setActiveElements(active);
    mainChart.draw();

    if (active.length > 0 && barEl) {
      positionAndShowTooltip(index, barSeries || (renderState.primary ? 'main' : 'compare'), barEl.x, barEl.y);
    } else {
      hideTooltip();
    }
  }

  /**
   * KPI カード用スパークライン
   * @param {HTMLCanvasElement} canvas
   * @param {Array<number|null>} values 分析データ
   * @param {string} metricKey 指標キー
   * @param {Array<number|null>|null} compareValues 比較データ（任意）
   */
  function renderSparkline(canvas, values, metricKey, compareValues) {
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const existing = sparkCharts.get(canvas.id);
    if (existing) {
      existing.destroy();
      sparkCharts.delete(canvas.id);
    }

    const theme = readTheme();
    const color = theme.colors[metricKey] || theme.primary;
    const hasPrimary = Boolean(
      Array.isArray(values) &&
      values.length > 0 &&
      values.some((v) => Fmt.isNum(v) && v >= 0)
    );
    const hasCompare = Boolean(
      Array.isArray(compareValues) &&
      compareValues.length > 0 &&
      compareValues.some((v) => Fmt.isNum(v) && v >= 0)
    );
    if (!hasPrimary && !hasCompare) return;

    const maxLen = Math.max(hasPrimary ? values.length : 0, hasCompare ? compareValues.length : 0);
    const labels = Array.from({ length: maxLen }, (_, i) => i);
    const datasets = [];

    if (hasPrimary) {
      datasets.push({
        label: '分析データ',
        data: values,
        borderColor: color,
        borderWidth: 2,
        borderDash: [],
        pointRadius: 0,
        tension: 0.35,
        spanGaps: false,
        fill: 'origin',
        order: 2,
        backgroundColor(context) {
          const area = context.chart.chartArea;
          if (!area) return withAlpha(color, hasCompare ? 0.08 : 0.15);
          const gradient = context.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
          gradient.addColorStop(0, withAlpha(color, hasCompare ? 0.22 : 0.35));
          gradient.addColorStop(1, withAlpha(color, 0));
          return gradient;
        }
      });
    }

    if (hasCompare) {
      datasets.push({
        label: '比較データ',
        data: compareValues,
        borderColor: withAlpha(color, hasPrimary ? 0.75 : 0.85),
        borderWidth: hasPrimary ? 1.6 : 1.9,
        borderDash: [3.5, 3],
        pointRadius: 0,
        tension: 0.35,
        spanGaps: false,
        fill: hasPrimary ? false : 'origin',
        order: 1,
        backgroundColor: hasPrimary ? undefined : function (context) {
          const area = context.chart.chartArea;
          if (!area) return withAlpha(color, 0.1);
          const gradient = context.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
          gradient.addColorStop(0, withAlpha(color, 0.24));
          gradient.addColorStop(1, withAlpha(color, 0));
          return gradient;
        }
      });
    }

    const chart = new global.Chart(canvas, {
      type: 'line',
      data: {
        labels,
        datasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 600 },
        events: [],
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: { display: false },
          y: { display: false, beginAtZero: true }
        },
        layout: { padding: { top: 3, bottom: 0, left: 1, right: 1 } }
      }
    });
    sparkCharts.set(canvas.id, chart);
  }

  /**
   * KPIカード用の時間帯区分色分け横棒グラフ（スパークライン）を描画。
   * 比較データがある場合は上下2段（分析 / 比較）、片方のみの場合は1段で表示する。
   * @param {HTMLCanvasElement} canvas
   * @param {Array<{ band: object, sales: number, share: number }>} bandStats
   * @param {Array<{ band: object, sales: number, share: number }>|null} compareBandStats
   */
  function renderBandSparkline(canvas, bandStats, compareBandStats) {
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const existing = sparkCharts.get(canvas.id);
    if (existing) {
      existing.destroy();
      sparkCharts.delete(canvas.id);
    }

    const activePrimary = (bandStats || []).filter((st) => st.sales > 0);
    const totalSales = activePrimary.reduce((acc, st) => acc + st.sales, 0);
    const hasPrimary = totalSales > 0;

    const activeCompare = (compareBandStats || []).filter((st) => st.sales > 0);
    const cTotalSales = activeCompare.reduce((acc, st) => acc + (st.sales || 0), 0);
    const hasCompare = cTotalSales > 0;

    if (!hasPrimary && !hasCompare) return;

    const hasBoth = hasPrimary && hasCompare;
    const baseStats = hasPrimary ? activePrimary : activeCompare;
    const labels = hasBoth ? ['分析', '比較'] : (hasPrimary ? ['構成比'] : ['比較']);
    const barThickness = hasBoth ? 8 : 16;
    const count = baseStats.length;

    const datasets = baseStats.map((st, i) => {
      let borderRadius = 0;
      if (count === 1) {
        borderRadius = 3;
      } else if (i === 0) {
        borderRadius = { topLeft: 3, bottomLeft: 3, topRight: 0, bottomRight: 0 };
      } else if (i === count - 1) {
        borderRadius = { topRight: 3, bottomRight: 3, topLeft: 0, bottomLeft: 0 };
      }

      let data;
      if (hasBoth) {
        const primaryShare = (st.sales / totalSales) * 100;
        const cMatch = (compareBandStats || []).find((cs) => cs.band.id === st.band.id);
        const compareShare = (cMatch && cTotalSales > 0) ? (cMatch.sales / cTotalSales) * 100 : 0;
        data = [primaryShare, compareShare];
      } else if (hasPrimary) {
        data = [(st.sales / totalSales) * 100];
      } else {
        data = [(st.sales / cTotalSales) * 100];
      }

      return {
        label: st.band.name,
        data,
        backgroundColor: st.band.color || '#38bdf8',
        borderWidth: 0,
        barThickness,
        borderRadius
      };
    });

    const chart = new global.Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 400 },
        events: [],
        plugins: {
          legend: { display: false },
          tooltip: { enabled: false }
        },
        scales: {
          x: { display: false, stacked: true, min: 0, max: 100 },
          y: { display: false, stacked: true }
        },
        layout: { padding: { top: hasBoth ? 4 : 8, bottom: 4, left: 0, right: 0 } }
      }
    });
    sparkCharts.set(canvas.id, chart);
  }

  /** A4印刷出力用の固定ライトテーマ（ダークモード表示中でも紙面で鮮明に読める高コントラスト配色） */
  const PRINT_LIGHT_THEME = Object.freeze({
    isLight: true,
    colors: Object.freeze({
      sales: '#0284c7',
      discount: '#d97706',
      customers: '#059669',
      items: '#7c3aed',
      discountRate: '#e11d48'
    }),
    textMuted: '#475569',
    textMain: '#0f172a',
    primary: '#b45309',
    bg: '#ffffff',
    grid: 'rgba(15, 23, 42, 0.09)',
    pointBorder: '#ffffff',
    highlight: 'rgba(180, 83, 9, 0.08)'
  });

  /**
   * A4印刷PNG合成用に、指定ピクセルサイズのオフスクリーンCanvasへライトテーマ・高精細スケールで
   * メイン複合グラフを同期描画し、スナップショットCanvasを返す（画面上のチャート状態は一切変更しない）。
   * @param {number} width 描画幅(px)
   * @param {number} height 描画高さ(px)
   * @param {object|null} primary 分析データ
   * @param {object|null} compare 比較データ
   * @param {Record<string, boolean>} visibility 表示状態マップ
   * @returns {HTMLCanvasElement}
   */
  function renderMainForExport(width, height, primary, compare, visibility) {
    const safeW = Math.max(300, Math.min(4096, Math.round(Number(width) || 2600)));
    const safeH = Math.max(200, Math.min(4096, Math.round(Number(height) || 960)));
    if (!primary && !compare) {
      throw new Error('保存対象のデータがありません。');
    }

    const theme = PRINT_LIGHT_THEME;
    const vis = visibility || { sales: true, salesCompare: true, customers: true, items: true, discountRate: true, discount: false };

    let maxSales = 0;
    let maxDiscount = 0;
    let maxCustomers = 0;
    let maxItems = 0;
    let maxDiscountRate = 0;
    let minHour = Infinity;
    let maxHour = -Infinity;

    const scanMax = (ds) => {
      if (!ds || !Array.isArray(ds.slots)) return;
      for (let i = 0; i < ds.slots.length; i++) {
        const slot = ds.slots[i];
        if (!slot) continue;
        if (Number.isInteger(slot.hour)) {
          if (slot.hour < minHour) minHour = slot.hour;
          if (slot.hour > maxHour) maxHour = slot.hour;
        }
        if (slot.hasData) {
          if (Fmt.isNum(slot.sales) && slot.sales > maxSales) maxSales = slot.sales;
          if (Fmt.isNum(slot.discount) && slot.discount > maxDiscount) maxDiscount = slot.discount;
          if (Fmt.isNum(slot.customers) && slot.customers > maxCustomers) maxCustomers = slot.customers;
          if (Fmt.isNum(slot.items) && slot.items > maxItems) maxItems = slot.items;
          if (Fmt.isNum(slot.discountRate) && slot.discountRate > maxDiscountRate) maxDiscountRate = slot.discountRate;
        }
      }
    };
    scanMax(primary);
    scanMax(compare);

    const targetHours = [];
    if (Number.isFinite(minHour) && Number.isFinite(maxHour) && minHour <= maxHour) {
      for (let h = minHour; h <= maxHour; h++) targetHours.push(h);
    }

    const localLimits = {
      sales: computeTightMax(maxSales, 1000),
      discount: computeTightMax(maxDiscount, 10),
      customers: computeTightMax(maxCustomers, 1),
      items: computeTightMax(maxItems, 1),
      discountRate: computeTightMax(maxDiscountRate, 0.5)
    };

    const hasPrimary = Boolean(primary);
    const hasCompare = Boolean(compare);
    const hasBoth = hasPrimary && hasCompare;
    const hasDiscountColumn = Boolean(
      (primary && primary.hasDiscountColumn) || (compare && compare.hasDiscountColumn)
    );

    const scaleFactor = Math.max(1.2, Math.min(2.4, safeW / 1360));
    const datasets = [];

    const tuneForPrint = (ds, metricKey, series) => {
      const def = METRICS[metricKey];
      const isCmp = series === 'compare';
      const color = theme.colors[metricKey];
      if (def.type === 'bar') {
        const isVis = !ds._customHidden;
        const barAlpha = isCmp ? (hasBoth ? 0.25 : 0.42) : (metricKey === 'sales' ? 0.72 : 0.65);
        const borderAlpha = isCmp ? 0.8 : 1;
        ds.backgroundColor = isVis ? withAlpha(color, barAlpha) : 'transparent';
        ds.borderColor = isVis ? withAlpha(color, borderAlpha) : 'transparent';
        ds.borderWidth = isCmp
          ? { top: Math.round(2.4 * (scaleFactor / 1.8)), left: Math.round(1.8 * (scaleFactor / 1.8)), right: Math.round(1.8 * (scaleFactor / 1.8)), bottom: 0 }
          : Math.max(2, Math.round(2.2 * (scaleFactor / 1.8)));
        ds.borderDash = isCmp ? [7, 5] : [];
        ds.borderRadius = { topLeft: Math.round(4 * scaleFactor), topRight: Math.round(4 * scaleFactor) };
      } else {
        ds.borderWidth = isCmp ? (hasBoth ? 2.8 : 3.4) : 4.6;
        ds.borderDash = isCmp ? [10, 8] : [];
        ds.pointRadius = isCmp ? (hasBoth ? 4.4 : 5.4) : 6.8;
        ds.pointBorderWidth = isCmp ? 2.0 : 3.0;
      }
      return ds;
    };

    METRIC_ORDER.forEach((key) => {
      if (key === 'discount' && !hasDiscountColumn) return;
      const isSales = (key === 'sales');
      const mainVisible = isSales
        ? (vis.sales !== false && vis.salesMain !== false)
        : Boolean(vis[key]);
      const compareVisible = isSales
        ? (vis.salesCompare !== false)
        : Boolean(vis[key]);

      if (hasPrimary) {
        datasets.push(tuneForPrint(buildDataset(key, primary, 'main', theme, mainVisible, hasBoth, targetHours), key, 'main'));
      }
      if (hasCompare) {
        datasets.push(tuneForPrint(buildDataset(key, compare, 'compare', theme, compareVisible, hasBoth, targetHours), key, 'compare'));
      }
    });

    const salesActive = (hasPrimary && vis.sales !== false && vis.salesMain !== false) ||
      (hasCompare && vis.salesCompare !== false);
    const discountActive = hasDiscountColumn && Boolean(vis.discount);
    const isYenUnit = (!salesActive && discountActive);
    const targetSalesMax = salesActive
      ? localLimits.sales
      : (discountActive ? localLimits.discount : localLimits.sales);

    const tickSize = Math.round(11 * scaleFactor);
    const xTickSize = Math.round(11.5 * scaleFactor);
    const titleSize = Math.round(12 * scaleFactor);
    const tickFont = { family: FONT_NUM, size: tickSize, weight: '600' };
    const axisTitle = (text, color) => ({ display: true, text, color, font: { size: titleSize, weight: '700' } });
    const axisColor = isYenUnit ? theme.colors.discount : theme.colors.sales;

    const exportScales = {
      x: {
        grid: { display: false },
        ticks: { color: theme.textMain, font: { family: FONT_NUM, size: xTickSize, weight: '700' } },
        title: axisTitle('時間帯', theme.textMuted)
      },
      ySales: Object.assign({
        type: 'linear',
        position: 'left',
        beginAtZero: true,
        display: 'auto',
        title: axisTitle(isYenUnit ? '値引金額 (円)' : '売上 / 値引 (千円)', axisColor),
        ticks: {
          color: axisColor,
          font: tickFont,
          callback: (val) => {
            if (!Fmt.isNum(val)) return '';
            return isYenUnit
              ? Number(Math.round(val)).toLocaleString()
              : Number(Math.round(val / 1000)).toLocaleString();
          }
        },
        grid: { color: theme.grid, lineWidth: 1.4 }
      }, targetSalesMax !== undefined && targetSalesMax !== null ? { max: targetSalesMax } : {}),
      yCustomers: Object.assign({
        type: 'linear',
        position: 'right',
        beginAtZero: true,
        display: 'auto',
        title: axisTitle('客数 (人)', theme.colors.customers),
        ticks: { color: theme.colors.customers, font: tickFont, callback: (val) => Fmt.integer(val) },
        grid: { drawOnChartArea: false }
      }, localLimits.customers ? { max: localLimits.customers } : {}),
      yItems: Object.assign({
        type: 'linear',
        position: 'right',
        beginAtZero: true,
        display: 'auto',
        title: axisTitle('打数 (打数)', theme.colors.items),
        ticks: { color: theme.colors.items, font: tickFont, callback: (val) => Fmt.integer(val) },
        grid: { drawOnChartArea: false }
      }, localLimits.items ? { max: localLimits.items } : {}),
      yRate: Object.assign({
        type: 'linear',
        position: 'right',
        beginAtZero: true,
        display: 'auto',
        title: axisTitle('値引率 (%)', theme.colors.discountRate),
        ticks: { color: theme.colors.discountRate, font: tickFont, callback: (val) => Number(val).toFixed(1) + '%' },
        grid: { drawOnChartArea: false }
      }, localLimits.discountRate ? { max: localLimits.discountRate } : {})
    };

    const baseDS = primary || compare;
    const labels = targetHours.length > 0
      ? targetHours.map((h) => String(h).padStart(2, '0') + ':00')
      : baseDS.slots.map((s) => s.label);

    const offCanvas = document.createElement('canvas');
    offCanvas.width = safeW;
    offCanvas.height = safeH;

    const snapshotCanvas = document.createElement('canvas');
    snapshotCanvas.width = safeW;
    snapshotCanvas.height = safeH;

    let tempChart = null;
    try {
      tempChart = new global.Chart(offCanvas, {
        type: 'bar',
        data: { labels, datasets },
        options: {
          responsive: false,
          maintainAspectRatio: false,
          devicePixelRatio: 1,
          animation: false,
          events: [],
          layout: { padding: { top: 14, bottom: 4, left: 6, right: 6 } },
          plugins: {
            legend: { display: false },
            tooltip: { enabled: false }
          },
          scales: exportScales
        }
      });
      tempChart.draw();
      const snapCtx = snapshotCanvas.getContext('2d');
      snapCtx.fillStyle = '#ffffff';
      snapCtx.fillRect(0, 0, safeW, safeH);
      snapCtx.drawImage(offCanvas, 0, 0);
    } finally {
      if (tempChart) {
        try { tempChart.destroy(); } catch (e) {}
      }
    }

    return snapshotCanvas;
  }

  /**
   * テーマ背景とタイトルを付与した高解像度 PNG を保存する。
   * @param {string} fileName 無害化済みファイル名
   * @param {string} titleText 画像上部に描くタイトル
   */
  function exportChartImage(fileName, titleText) {
    if (!mainChart) throw new Error('保存対象のグラフがありません。');
    hideTooltip();

    const theme = readTheme();
    const source = mainChart.canvas;
    const ratio = mainChart.currentDevicePixelRatio || 1;
    const header = Math.round(EXPORT_HEADER_PX * ratio);

    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = source.width;
    exportCanvas.height = source.height + header;
    const ctx = exportCanvas.getContext('2d');
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    ctx.fillStyle = theme.textMain;
    ctx.font = '600 ' + Math.round(18 * ratio) + "px 'Inter', 'Meiryo', sans-serif";
    ctx.textBaseline = 'middle';
    ctx.fillText(titleText, Math.round(16 * ratio), Math.round(header / 2));
    ctx.drawImage(source, 0, header);

    exportCanvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      // クリック直後に revoke するとダウンロードが中断されるブラウザがあるため遅延させる
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  }

  const kanbanCharts = new Map();

  function destroyKanbanCharts() {
    kanbanCharts.forEach((chart) => {
      try {
        chart.destroy();
      } catch (e) {}
    });
    kanbanCharts.clear();
  }

  /**
   * カンバンカード用のコンパクト時間帯グラフを描画
   * - 余計なチップや表は置かず、時間帯推移（売上棒＋客数線）を美しく表示
   * @param {HTMLCanvasElement} canvas
   * @param {object|null} primaryData
   * @param {object|null} compareData
   */
  function renderKanbanChart(canvas, primaryData, compareData, onClickCallback) {
    if (!canvas || !(canvas instanceof HTMLCanvasElement)) return null;

    if (kanbanCharts.has(canvas)) {
      try { kanbanCharts.get(canvas).destroy(); } catch (e) {}
      kanbanCharts.delete(canvas);
    }

    const hasPrimary = Boolean(primaryData && Array.isArray(primaryData.slots));
    const hasCompare = Boolean(compareData && Array.isArray(compareData.slots));
    if (!hasPrimary && !hasCompare) return null;

    const sourceData = hasPrimary ? primaryData : compareData;
    const labels = sourceData.slots.map((s) => s.label);
    const theme = readTheme();

    const datasets = [];

    // 1. 分析データ（主データ）
    if (hasPrimary) {
      datasets.push({
        label: '売上',
        type: 'bar',
        data: primaryData.slots.map((s) => (s.hasData ? s.sales : null)),
        yAxisID: 'ySales',
        backgroundColor: withAlpha(theme.colors.sales, 0.75),
        borderColor: theme.colors.sales,
        borderWidth: 1,
        borderRadius: 3,
        order: 10
      });
      datasets.push({
        label: '客数',
        type: 'line',
        data: primaryData.slots.map((s) => (s.hasData ? s.customers : null)),
        yAxisID: 'yCount',
        borderColor: theme.colors.customers,
        backgroundColor: theme.colors.customers,
        borderWidth: 2,
        pointRadius: 2.5,
        pointHoverRadius: 4,
        tension: 0.25,
        order: 2
      });
    }

    // 2. 比較データ（重ね合わせ）
    if (hasCompare) {
      datasets.push({
        label: '売上(比較)',
        type: 'bar',
        data: compareData.slots.map((s) => (s.hasData ? s.sales : null)),
        yAxisID: 'ySales',
        backgroundColor: withAlpha(theme.colors.sales, 0.3),
        borderColor: withAlpha(theme.colors.sales, 0.6),
        borderWidth: 1,
        borderRadius: 3,
        order: 11
      });
      datasets.push({
        label: '客数(比較)',
        type: 'line',
        data: compareData.slots.map((s) => (s.hasData ? s.customers : null)),
        yAxisID: 'yCount',
        borderColor: withAlpha(theme.colors.customers, 0.6),
        borderDash: [4, 3],
        pointRadius: 2,
        tension: 0.25,
        order: 3
      });
    }

    const config = {
      type: 'bar',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 300 },
        interaction: { mode: 'index', intersect: false },
        onClick: (event, elements, chart) => {
          if (typeof onClickCallback === 'function') {
            onClickCallback();
          }
        },
        plugins: {
          legend: {
            display: true,
            position: 'top',
            labels: {
              boxWidth: 10,
              boxHeight: 10,
              color: theme.textMuted,
              font: { family: FONT_NUM, size: 10.5 }
            }
          },
          tooltip: {
            enabled: true,
            backgroundColor: 'rgba(10, 18, 36, 0.94)',
            titleColor: '#ffffff',
            bodyColor: '#e2e8f0',
            borderColor: 'rgba(255, 255, 255, 0.15)',
            borderWidth: 1,
            padding: 8,
            titleFont: { size: 11 },
            bodyFont: { size: 11 },
            callbacks: {
              label: (ctx) => {
                const val = ctx.raw;
                if (val === null || val === undefined) return ctx.dataset.label + ': -';
                if (ctx.dataset.yAxisID === 'ySales') {
                  return ctx.dataset.label + ': ¥' + Math.round(val).toLocaleString();
                }
                return ctx.dataset.label + ': ' + Math.round(val).toLocaleString() + '人';
              }
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: theme.textMuted,
              font: { family: FONT_NUM, size: 9.5 },
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 8
            }
          },
          ySales: {
            type: 'linear',
            position: 'left',
            beginAtZero: true,
            grid: { color: theme.grid },
            ticks: {
              color: theme.textMuted,
              font: { family: FONT_NUM, size: 9 },
              callback: (v) => (v >= 10000 ? (v / 10000) + '万' : v)
            }
          },
          yCount: {
            type: 'linear',
            position: 'right',
            beginAtZero: true,
            grid: { display: false },
            ticks: {
              color: theme.textMuted,
              font: { family: FONT_NUM, size: 9 },
              callback: (v) => v + '人'
            }
          }
        }
      }
    };

    const chart = new global.Chart(canvas, config);
    kanbanCharts.set(canvas, chart);
    return chart;
  }

  function destroyMainChart() {
    if (mainChart) {
      mainChart.canvas.removeEventListener('mousemove', handleCanvasMouseMove);
      mainChart.canvas.removeEventListener('mouseleave', handleCanvasLeave);
      mainChart.destroy();
      mainChart = null;
    }
    hideTooltip();
  }

  function destroyAll() {
    destroyMainChart();
    destroyKanbanCharts();
    sparkCharts.forEach((chart) => chart.destroy());
    sparkCharts.clear();
    renderState.primary = null;
    renderState.compare = null;
    renderState.hours = [];
  }

  global.HourlyChart = Object.freeze({
    METRICS,
    renderMain: renderMainChart,
    renderKanbanChart,
    destroyKanbanCharts,
    renderSparkline,
    renderBandSparkline,
    setMetricVisibility,
    highlightIndex,
    exportImage: exportChartImage,
    renderMainForExport,
    PRINT_LIGHT_THEME,
    destroyAll
  });
})(window);
