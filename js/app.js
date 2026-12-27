/**
 * app.js
 * 画面制御: 複数ファイル読込 / 合算・平均集約 / 時間帯区分カスタマイズ / IndexedDB永続化 / KPI / グラフ / テーブル / テーマ / 全画面 / リセット
 *
 * セキュリティ方針:
 * - DOM 生成は createElement + textContent のみ (innerHTML 等は使用しない)
 * - 外部スクリプト・外部通信は遮断 (IndexedDB と localStorage のみ)
 * - フレーム内表示を拒否 (Clickjacking 対策)
 */
(function (global) {
  'use strict';

  // Clickjacking 対策: 他サイトの iframe 内で操作させない
  if (global.top !== global.self) {
    document.body.replaceChildren();
    return;
  }

  const Parser = global.HourlyParser;
  const HourlyChart = global.HourlyChart;
  const HourlyStorage = global.HourlyStorage;
  const Fmt = global.Fmt;

  const THEME_STORAGE_KEY = 'hourly_sales_theme';
  const ALLOWED_THEMES = Object.freeze(['dark', 'light']);
  const ALLOWED_RESET_TARGETS = Object.freeze(['main', 'compare', 'both']);
  const RESET_CONFIRM_LABELS = Object.freeze({
    main: '分析データを一括削除',
    compare: '比較データを一括削除',
    both: '両方のデータを一括削除'
  });
  const RESET_COMPLETE_MESSAGES = Object.freeze({
    main: '全店舗の「分析データ」を一括削除しました。',
    compare: '全店舗の「比較データ」を一括削除しました。',
    both: '全店舗の「分析データ」と「比較データ」を一括削除しました。'
  });
  const STATUS_AUTO_HIDE_MS = 6000;
  const MAX_EXPORT_NAME_LENGTH = 100;

  /** デフォルトの時間帯区分: 朝・昼・夜 の3区分 */
  const DEFAULT_TIME_BANDS = Object.freeze([
    { id: 'b_morning', name: '朝', from: 8, to: 10, enabled: true, color: '#7dd3fc' },
    { id: 'b_lunch', name: '昼', from: 11, to: 16, enabled: true, color: '#38bdf8' },
    { id: 'b_night', name: '夜', from: 17, to: 23, enabled: true, color: '#a855f7' }
  ]);

  /** プリセット定義 */
  const BAND_PRESETS = Object.freeze({
    standard: [
      { id: 'b_morning', name: '朝', from: 8, to: 10, enabled: true, color: '#7dd3fc' },
      { id: 'b_lunch', name: '昼', from: 11, to: 16, enabled: true, color: '#38bdf8' },
      { id: 'b_night', name: '夜', from: 17, to: 23, enabled: true, color: '#a855f7' }
    ],
    detail_5: [
      { id: 'b_morning', name: '朝', from: 8, to: 10, enabled: true, color: '#7dd3fc' },
      { id: 'b_lunch', name: '昼', from: 11, to: 13, enabled: true, color: '#38bdf8' },
      { id: 'b_afternoon', name: '午後', from: 14, to: 16, enabled: true, color: '#34d399' },
      { id: 'b_evening', name: '夕方', from: 17, to: 19, enabled: true, color: '#d4af37' },
      { id: 'b_night', name: '夜', from: 20, to: 23, enabled: true, color: '#a855f7' }
    ],
    lunch_dinner: [
      { id: 'b_lunch', name: '昼', from: 11, to: 14, enabled: true, color: '#38bdf8' },
      { id: 'b_dinner', name: '夜', from: 17, to: 21, enabled: true, color: '#a855f7' }
    ],
    morning_night: [
      { id: 'b_morning', name: '朝', from: 8, to: 11, enabled: true, color: '#7dd3fc' },
      { id: 'b_night', name: '夜', from: 18, to: 23, enabled: true, color: '#a855f7' }
    ],
    three_shifts: [
      { id: 'b_morning', name: '朝', from: 8, to: 10, enabled: true, color: '#7dd3fc' },
      { id: 'b_lunch', name: '昼', from: 11, to: 16, enabled: true, color: '#38bdf8' },
      { id: 'b_night', name: '夜', from: 17, to: 23, enabled: true, color: '#a855f7' }
    ]
  });

  const BAND_COLORS = Object.freeze(['#7dd3fc', '#38bdf8', '#34d399', '#d4af37', '#a855f7', '#fb7185', '#fbbf24', '#818cf8', '#2dd4bf']);

  /** テーブル列定義 (group: hour=時間帯値 / cum=累計 / cmp=比較) */
  const TABLE_COLUMNS = Object.freeze([
    { key: 'hour', label: '時間', group: 'hour', format: null },
    { key: 'sales', label: '金額', group: 'hour', format: Fmt.yen, heat: 'sales' },
    { key: 'customers', label: '客数', group: 'hour', format: (v) => Fmt.integer(v), heat: 'customers' },
    { key: 'items', label: '打数', group: 'hour', format: (v) => Fmt.integer(v), heat: 'items' },
    { key: 'discount', label: '値引', group: 'hour', format: Fmt.yen, heat: 'discount' },
    { key: 'discountRate', label: '値引率', group: 'hour', format: (v) => Fmt.percent(v), heat: 'discount-rate' },
    { key: 'cumSales', label: '金額累計', group: 'cum', format: Fmt.yen },
    { key: 'cumCustomers', label: '客数累計', group: 'cum', format: (v) => Fmt.integer(v) },
    { key: 'cumItems', label: '打数累計', group: 'cum', format: (v) => Fmt.integer(v) },
    { key: 'cumDiscount', label: '値引累計', group: 'cum', format: Fmt.yen },
    { key: 'cumDiscountRate', label: '値引累計率', group: 'cum', format: (v) => Fmt.percent(v) }
  ]);

  const COMPARE_COLUMNS = Object.freeze([
    { key: 'cmpSales', label: '売上 比較比', source: 'sales', mode: 'ratio' },
    { key: 'cmpCustomers', label: '客数 比較比', source: 'customers', mode: 'ratio' },
    { key: 'cmpItems', label: '打数 比較比', source: 'items', mode: 'ratio' },
    { key: 'cmpDiscountRate', label: '値引率 差', source: 'discountRate', mode: 'point' }
  ]);

  const PRIMARY_COMPARE_COLUMNS = Object.freeze([
    { key: 'cmpSales', label: '売上 分析比', source: 'sales', mode: 'ratio' },
    { key: 'cmpCustomers', label: '客数 分析比', source: 'customers', mode: 'ratio' },
    { key: 'cmpItems', label: '打数 分析比', source: 'items', mode: 'ratio' },
    { key: 'cmpDiscountRate', label: '値引率 差', source: 'discountRate', mode: 'point' }
  ]);

  const state = {
    rawMainFiles: [],     // アップロードされた個別の解析済みデータセット配列
    rawCompareFiles: [],  // 比較スロットのデータセット配列
    aggMode: 'sum',       // 'sum' | 'avg'
    primary: null,        // 集約済みメインデータセット
    compare: null,        // 集約済み比較データセット
    tableView: 'primary', // 'primary' | 'compare' (テーブルに表示する対象)
    timeBands: JSON.parse(JSON.stringify(DEFAULT_TIME_BANDS)),
    visibility: { sales: true, salesCompare: true, customers: true, items: true, discountRate: true, discount: false },
    sort: { key: 'hour', direction: 'asc' },
    activeRowIndex: null,
    loadSequence: { main: 0, compare: 0 },
    statusTimerId: null,
    profiles: [HourlyStorage ? HourlyStorage.DEFAULT_PROFILE_NAME : 'デフォルト'],
    currentProfile: HourlyStorage ? HourlyStorage.DEFAULT_PROFILE_NAME : 'デフォルト',
    currentViewMode: 'single', // 'single' | 'kanban'
    isResettingData: false,
    isExportingPng: false
  };

  const dom = {};
  const rowByIndex = new Map();

  // ---------------------------------------------------------------------------
  // 初期化
  // ---------------------------------------------------------------------------

  function cacheDom() {
    const ids = [
      'status-message', 'file-input-main', 'file-input-compare', 'file-name-main', 'file-name-compare',
      'drop-zone-main', 'drop-zone-compare', 'btn-mode-sum', 'btn-mode-avg', 'btn-export-png',
      'btn-toggle-table', 'btn-reset-data', 'btn-fullscreen', 'btn-theme-toggle', 'chart-main-title',
      'chart-sub-title', 'chart-wrapper', 'chart-placeholder', 'main-chart-canvas', 'chart-tooltip',
      'chip-sales-main', 'chip-sales-compare',
      'compare-legend', 'legend-main-label', 'legend-compare-label', 'share-section', 'share-bar',
      'share-bar-compare-container', 'share-bar-compare', 'share-meta-main', 'share-meta-compare',
      'share-legend', 'btn-toggle-band-settings', 'band-settings-panel', 'band-list', 'btn-add-band',
      'btn-close-band-settings', 'table-container', 'table-header-row', 'table-body', 'table-foot',
      'table-main-title', 'table-hint', 'table-view-toggle', 'btn-table-view-primary', 'btn-table-view-compare',
      'kpi-sales-label', 'kpi-customers-label', 'kpi-items-label', 'kpi-peak-split', 'kpi-peak-split-sub',
      'kpi-peak-split-badge',
      'kpi-sales-compare', 'kpi-customers-compare', 'kpi-items-compare',
      'kpi-avg-spend-compare', 'kpi-discount-rate-compare', 'kpi-peak-split-compare',
      'file-manager-dialog', 'file-manager-title', 'file-manager-subtitle', 'btn-close-file-manager',
      'cb-select-all-files', 'btn-delete-selected-files', 'btn-clear-slot-all', 'file-manager-list',
      'btn-add-more-files', 'btn-file-manager-done',
      'select-store-profile', 'btn-add-store-profile', 'btn-rename-store-profile', 'btn-delete-store-profile',
      'profile-dialog', 'profile-dialog-title', 'btn-close-profile-dialog', 'input-profile-name',
      'profile-error-message', 'btn-cancel-profile-dialog', 'btn-save-profile-dialog',
      'btn-view-single', 'btn-view-kanban', 'kanban-view-container', 'kanban-grid', 'kanban-store-count-badge',
      'delete-confirm-dialog', 'delete-dialog-title', 'btn-close-delete-dialog', 'delete-target-store-name', 'btn-cancel-delete-dialog', 'btn-confirm-delete-dialog',
      'reset-confirm-dialog', 'reset-dialog-title', 'btn-close-reset-dialog', 'btn-cancel-reset-dialog', 'btn-confirm-reset-dialog',
      'radio-reset-main', 'radio-reset-compare', 'radio-reset-both'
    ];
    ids.forEach((id) => {
      const node = document.getElementById(id);
      if (node) dom[id] = node;
    });
  }

  async function init() {
    cacheDom();
    initTheme();
    initFullscreen();
    setupDropZone(dom['drop-zone-main'], dom['file-input-main'], 'main');
    setupDropZone(dom['drop-zone-compare'], dom['file-input-compare'], 'compare');
    setupPlaceholderDrop();
    preventWindowFileDrop();
    setupFileManagerEvents();
    setupProfileEvents();

    if (dom['btn-mode-sum']) {
      dom['btn-mode-sum'].addEventListener('click', () => setAggMode('sum'));
    }
    if (dom['btn-mode-avg']) {
      dom['btn-mode-avg'].addEventListener('click', () => setAggMode('avg'));
    }

    if (dom['btn-table-view-primary']) {
      dom['btn-table-view-primary'].addEventListener('click', () => setTableView('primary'));
    }
    if (dom['btn-table-view-compare']) {
      dom['btn-table-view-compare'].addEventListener('click', () => setTableView('compare'));
    }

    dom['btn-export-png'].addEventListener('click', exportPng);
    dom['btn-toggle-table'].addEventListener('click', toggleTable);
    dom['btn-reset-data'].addEventListener('click', openResetConfirmDialog);
    dom['btn-theme-toggle'].addEventListener('click', toggleTheme);

    // 表示ビュー切り替え (個別店舗 / 全店同時比較カンバン)
    if (dom['btn-view-single']) {
      dom['btn-view-single'].addEventListener('click', () => switchViewMode('single'));
    }
    if (dom['btn-view-kanban']) {
      dom['btn-view-kanban'].addEventListener('click', () => switchViewMode('kanban'));
    }

    // 全店舗データ一括削除確認ダイアログ
    setupResetDialogEvents();

    // 店舗プロファイル削除確認ダイアログ
    if (dom['btn-close-delete-dialog']) {
      dom['btn-close-delete-dialog'].addEventListener('click', closeDeleteProfileDialog);
    }
    if (dom['btn-cancel-delete-dialog']) {
      dom['btn-cancel-delete-dialog'].addEventListener('click', closeDeleteProfileDialog);
    }
    if (dom['btn-confirm-delete-dialog']) {
      dom['btn-confirm-delete-dialog'].addEventListener('click', executeDeleteProfile);
    }

    document.querySelectorAll('.metric-chip').forEach((chip) => {
      chip.addEventListener('click', () => toggleMetric(chip));
    });

    setupBandSettingsEvents();
    renderTableHeader();
    renderEmptyTable();

    // 店舗プロファイル初期化 (ハッシュまたは保存済みリストから)
    await initProfiles();

    // データの永続化復元 (IndexedDB)
    await restorePersistedState();
    renderBandSettingsList();
  }

  // ---------------------------------------------------------------------------
  // 時間帯区分カスタマイズ
  // ---------------------------------------------------------------------------

  function setupBandSettingsEvents() {
    if (dom['btn-toggle-band-settings']) {
      dom['btn-toggle-band-settings'].addEventListener('click', () => {
        const panel = dom['band-settings-panel'];
        const isHidden = panel.classList.contains('hidden');
        panel.classList.toggle('hidden', !isHidden);
        dom['btn-toggle-band-settings'].textContent = isHidden ? '時間帯区分を閉じる ▲' : '時間帯区分を設定';
        dom['btn-toggle-band-settings'].setAttribute('aria-expanded', String(isHidden));
        if (isHidden) renderBandSettingsList();
      });
    }

    if (dom['btn-close-band-settings']) {
      dom['btn-close-band-settings'].addEventListener('click', () => {
        dom['band-settings-panel'].classList.add('hidden');
        dom['btn-toggle-band-settings'].textContent = '時間帯区分を設定';
        dom['btn-toggle-band-settings'].setAttribute('aria-expanded', 'false');
      });
    }

    if (dom['btn-add-band']) {
      dom['btn-add-band'].addEventListener('click', () => {
        const nextIdx = state.timeBands.length + 1;
        const color = BAND_COLORS[(nextIdx - 1) % BAND_COLORS.length];
        state.timeBands.push({
          id: 'b_' + Date.now(),
          name: '区分' + nextIdx,
          from: 12,
          to: 13,
          enabled: true,
          color: color
        });
        renderBandSettingsList();
        applyBandChanges();
      });
    }

    document.querySelectorAll('.btn-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetKey = btn.dataset.preset;
        if (presetKey === 'reset' || presetKey === 'standard') {
          state.timeBands = JSON.parse(JSON.stringify(DEFAULT_TIME_BANDS));
        } else if (BAND_PRESETS[presetKey]) {
          state.timeBands = JSON.parse(JSON.stringify(BAND_PRESETS[presetKey]));
        }
        renderBandSettingsList();
        applyBandChanges();
        showStatus('時間帯区分のプリセットを適用しました。', 'info');
      });
    });
  }

  function renderBandSettingsList() {
    const list = dom['band-list'];
    if (!list) return;
    list.replaceChildren();

    state.timeBands.forEach((band, index) => {
      const row = document.createElement('div');
      row.className = 'band-row' + (band.enabled ? '' : ' disabled');

      // 有効チェックボックス
      const cbLabel = document.createElement('label');
      cbLabel.className = 'band-checkbox-label';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'band-checkbox';
      cb.checked = Boolean(band.enabled);
      cb.addEventListener('change', () => {
        band.enabled = cb.checked;
        row.classList.toggle('disabled', !cb.checked);
        applyBandChanges();
      });
      cbLabel.appendChild(cb);
      cbLabel.appendChild(document.createTextNode('有効'));
      row.appendChild(cbLabel);

      // 区分名入力
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'band-name-input';
      nameInput.value = band.name;
      nameInput.placeholder = '区分名';
      nameInput.maxLength = 15;
      nameInput.addEventListener('input', () => {
        band.name = Parser.sanitizeDisplayText(nameInput.value, 15) || '区分';
        applyBandChanges();
      });
      row.appendChild(nameInput);

      // 時間帯範囲 (from 〜 to)
      const rangeGroup = document.createElement('div');
      rangeGroup.className = 'band-range-group';

      const selectFrom = createHourSelect(band.from, (val) => {
        band.from = val;
        if (band.from > band.to) {
          band.to = band.from;
          selectTo.value = String(band.to);
        }
        applyBandChanges();
      });

      const sep = document.createElement('span');
      sep.textContent = '〜';

      const selectTo = createHourSelect(band.to, (val) => {
        band.to = val;
        if (band.to < band.from) {
          band.from = band.to;
          selectFrom.value = String(band.from);
        }
        applyBandChanges();
      });

      rangeGroup.append(selectFrom, sep, selectTo);
      row.appendChild(rangeGroup);

      // カラーピッカー
      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.className = 'band-color-picker';
      colorInput.value = band.color || '#38bdf8';
      colorInput.title = '区分の表示色を変更';
      colorInput.addEventListener('input', () => {
        band.color = colorInput.value;
        applyBandChanges();
      });
      row.appendChild(colorInput);

      // 削除ボタン
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-remove-band';
      removeBtn.textContent = '削除';
      removeBtn.title = 'この区分を削除';
      removeBtn.addEventListener('click', () => {
        state.timeBands.splice(index, 1);
        renderBandSettingsList();
        applyBandChanges();
      });
      row.appendChild(removeBtn);

      list.appendChild(row);
    });
  }

  function createHourSelect(selectedHour, onChange) {
    const select = document.createElement('select');
    select.className = 'band-time-select';
    for (let h = Parser.HOUR_START; h <= Parser.HOUR_END; h++) {
      const opt = document.createElement('option');
      opt.value = String(h);
      opt.textContent = String(h).padStart(2, '0') + ':00';
      if (h === selectedHour) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      onChange(Number(select.value));
    });
    return select;
  }

  function applyBandChanges() {
    if (state.primary || state.compare) {
      renderShareBar(state.primary, state.compare);
      renderKpiPeakSplit(state.primary, state.compare);
    }
    persistCurrentState();
  }

  // ---------------------------------------------------------------------------
  // IndexedDB 永続化 & 復元
  // ---------------------------------------------------------------------------

  async function persistCurrentState() {
    if (!HourlyStorage) return;
    const dataToSave = {
      rawMainFiles: state.rawMainFiles,
      rawCompareFiles: state.rawCompareFiles,
      primary: state.primary,
      compare: state.compare,
      aggMode: state.aggMode,
      timeBands: state.timeBands,
      visibility: state.visibility,
      sort: state.sort
    };
    await HourlyStorage.saveState(dataToSave, state.currentProfile);
  }

  async function restorePersistedState(targetProfile) {
    if (!HourlyStorage) return;
    try {
      const profileToLoad = targetProfile || state.currentProfile;
      const saved = await HourlyStorage.loadState(profileToLoad);
      if (!saved) {
        // 他プロファイルまたは既存ファイルプールからこの店舗に合致するファイルを自動検索
        let matchedMain = [];
        let matchedCompare = [];
        try {
          const allProfiles = await HourlyStorage.loadAllProfilesState();
          const candidateMain = [];
          const candidateCompare = [];
          if (Array.isArray(state.rawMainFiles)) candidateMain.push(...state.rawMainFiles);
          if (Array.isArray(state.rawCompareFiles)) candidateCompare.push(...state.rawCompareFiles);
          if (Array.isArray(allProfiles)) {
            allProfiles.forEach((item) => {
              if (item && item.state) {
                if (Array.isArray(item.state.rawMainFiles)) candidateMain.push(...item.state.rawMainFiles);
                if (Array.isArray(item.state.rawCompareFiles)) candidateCompare.push(...item.state.rawCompareFiles);
              }
            });
          }
          const isMatch = (f) => {
            if (!f || !f.meta) return false;
            const sName = f.meta.storeName || '';
            const fName = f.meta.fileName || '';
            return Parser ? (Parser.matchStoreName(sName, profileToLoad) || Parser.matchStoreName(fName, profileToLoad)) : (sName === profileToLoad);
          };
          const dedupe = (list) => {
            const seen = new Set();
            return list.filter((f) => {
              const k = f.meta?.fileName || JSON.stringify(f.meta);
              if (seen.has(k)) return false;
              seen.add(k);
              return true;
            });
          };
          matchedMain = dedupe(candidateMain.filter(isMatch));
          matchedCompare = dedupe(candidateCompare.filter(isMatch));
        } catch (scanErr) {
          console.warn('[restorePersistedState] scan pool error:', scanErr);
        }

        if (matchedMain.length > 0 || matchedCompare.length > 0) {
          state.rawMainFiles = matchedMain;
          state.rawCompareFiles = matchedCompare;
          state.aggMode = 'sum';
          recomputeAggregates();
          updateDashboard();
          await persistCurrentState();
          return;
        }

        state.rawMainFiles = [];
        state.rawCompareFiles = [];
        state.primary = null;
        state.compare = null;
        state.aggMode = 'sum';
        state.activeRowIndex = null;
        state.timeBands = JSON.parse(JSON.stringify(DEFAULT_TIME_BANDS));
        updateFilePill('main', null);
        updateFilePill('compare', null);
        updateAggModeButtons();
        recomputeAggregates();
        updateDashboard();
        return;
      }
      state.rawMainFiles = (Array.isArray(saved.rawMainFiles) && saved.rawMainFiles.length > 0) ? saved.rawMainFiles : [];
      state.rawCompareFiles = (Array.isArray(saved.rawCompareFiles) && saved.rawCompareFiles.length > 0) ? saved.rawCompareFiles : [];
      state.aggMode = (saved.aggMode === 'sum' || saved.aggMode === 'avg') ? saved.aggMode : 'sum';
      if (Array.isArray(saved.timeBands) && saved.timeBands.length > 0) {
        state.timeBands = saved.timeBands.slice(0, 12).map((b, idx) => {
          const rawFrom = Number.isInteger(b && b.from) ? Math.max(0, Math.min(24, b.from)) : 8;
          const rawTo = Number.isInteger(b && b.to) ? Math.max(0, Math.min(24, b.to)) : 23;
          return {
            id: (b && typeof b.id === 'string' && b.id.length <= 40) ? b.id : ('b_restored_' + idx),
            name: (Parser ? Parser.sanitizeDisplayText(b && b.name, 15) : String((b && b.name) || '').slice(0, 15)) || ('区分' + (idx + 1)),
            from: Math.min(rawFrom, rawTo),
            to: Math.max(rawFrom, rawTo),
            enabled: Boolean(b ? b.enabled : true),
            color: (b && typeof b.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(b.color)) ? b.color : BAND_COLORS[idx % BAND_COLORS.length]
          };
        });
      } else {
        state.timeBands = JSON.parse(JSON.stringify(DEFAULT_TIME_BANDS));
      }
      if (saved.visibility && typeof saved.visibility === 'object') {
        const allowedVisKeys = ['sales', 'salesCompare', 'customers', 'items', 'discountRate', 'discount'];
        allowedVisKeys.forEach((vk) => {
          if (Object.prototype.hasOwnProperty.call(saved.visibility, vk)) {
            state.visibility[vk] = Boolean(saved.visibility[vk]);
          }
        });
        document.querySelectorAll('.metric-chip').forEach((chip) => {
          const k = chip.dataset.metric;
          const series = chip.dataset.series;
          const visibilityKey = (k === 'sales' && series === 'compare') ? 'salesCompare' : k;
          if (Object.prototype.hasOwnProperty.call(state.visibility, visibilityKey)) {
            chip.setAttribute('aria-pressed', String(state.visibility[visibilityKey]));
          }
        });
      }
      if (saved.sort && typeof saved.sort.key === 'string' && saved.sort.key.length <= 30) {
        state.sort = {
          key: saved.sort.key,
          direction: saved.sort.direction === 'desc' ? 'desc' : 'asc'
        };
      }

      updateAggModeButtons();
      recomputeAggregates();
      if (state.primary) {
        updateFilePill('main', state.primary);
      } else {
        updateFilePill('main', null);
      }
      if (state.compare) {
        updateFilePill('compare', state.compare);
      } else {
        updateFilePill('compare', null);
      }
      updateDashboard();
      if (state.primary || state.compare) {
        showStatus('「' + profileToLoad + '」の保存データを復元しました。', 'info');
      }
    } catch (e) {
      console.warn('[HourlySales] failed to restore state:', e);
    }
  }

  // ---------------------------------------------------------------------------
  // 集約モード (合算 / 平均)
  // ---------------------------------------------------------------------------

  function setAggMode(mode) {
    if (state.aggMode === mode) return;
    state.aggMode = mode;
    updateAggModeButtons();
    recomputeAggregates();
    updateDashboard();
    persistCurrentState();
  }

  function updateAggModeButtons() {
    if (dom['btn-mode-sum']) {
      dom['btn-mode-sum'].classList.toggle('active', state.aggMode === 'sum');
    }
    if (dom['btn-mode-avg']) {
      dom['btn-mode-avg'].classList.toggle('active', state.aggMode === 'avg');
    }
  }

  function recomputeAggregates() {
    if (state.rawMainFiles.length > 0) {
      state.primary = Parser.aggregate(state.rawMainFiles, state.aggMode);
      updateFilePill('main', state.primary);
    } else {
      state.primary = null;
      updateFilePill('main', null);
    }

    if (state.rawCompareFiles.length > 0) {
      state.compare = Parser.aggregate(state.rawCompareFiles, state.aggMode);
      updateFilePill('compare', state.compare);
    } else {
      state.compare = null;
      updateFilePill('compare', null);
    }
  }

  // ---------------------------------------------------------------------------
  // ファイル読込 (複数ファイル対応)
  // ---------------------------------------------------------------------------

  function setupDropZone(zone, input, slot) {
    input.addEventListener('change', () => {
      if (input.files && input.files.length > 0) {
        handleFiles(Array.from(input.files), slot);
      }
      input.value = '';
    });

    zone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        input.click();
      }
    });

    ['dragenter', 'dragover'].forEach((type) => {
      zone.addEventListener(type, (event) => {
        event.preventDefault();
        zone.classList.add('drag-over');
      });
    });
    ['dragleave', 'dragend'].forEach((type) => {
      zone.addEventListener(type, () => zone.classList.remove('drag-over'));
    });
    zone.addEventListener('drop', (event) => {
      event.preventDefault();
      event.stopPropagation();
      zone.classList.remove('drag-over');
      const files = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
      if (files.length > 0) handleFiles(files, slot);
    });
  }

  function setupPlaceholderDrop() {
    const wrapper = dom['chart-wrapper'];
    if (!wrapper) return;
    wrapper.addEventListener('dragover', (event) => {
      if (!state.primary && !state.compare) event.preventDefault();
    });
    wrapper.addEventListener('drop', (event) => {
      if (state.primary || state.compare) return;
      event.preventDefault();
      event.stopPropagation();
      const files = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
      if (files.length > 0) handleFiles(files, 'main');
    });
  }

  function preventWindowFileDrop() {
    global.addEventListener('dragover', (event) => event.preventDefault());
    global.addEventListener('drop', (event) => event.preventDefault());
  }

  /**
   * 複数ファイルの非同期読み込み・解析（逐次メモリ解放 & メインスレッド開放型）
   * @param {Array<File>} files
   * @param {'main'|'compare'} slot
   */
  async function handleFiles(files, slot) {
    const validFiles = files.filter((f) => /\.(csv|xlsx|xls|xlsm|xlsb)$/i.test(f.name));
    if (validFiles.length === 0) {
      showStatus('CSVまたはExcelファイル（.xlsx, .xls等）を指定してください。', 'error');
      return;
    }

    const totalCount = validFiles.length;
    const sequence = ++state.loadSequence[slot];
    const isLargeBatch = totalCount >= 8;

    showStatus(totalCount + '件のファイルを読み込み解析中...', 'info', 0);

    const parsedSets = [];
    const errors = [];
    const BATCH_YIELD_INTERVAL = 3; // 3ファイルごとにメインスレッドを開放しGC機会を提供

    for (let i = 0; i < totalCount; i++) {
      if (sequence !== state.loadSequence[slot]) return;

      const file = validFiles[i];

      // 大量ファイル処理時は進捗を更新し、メインスレッドを開放してUIの固まりとメモリ蓄積を防止
      if (isLargeBatch && (i % BATCH_YIELD_INTERVAL === 0 || i === totalCount - 1)) {
        showStatus('ファイル解析中: ' + (i + 1) + ' / ' + totalCount + '件 (' + Math.round(((i + 1) / totalCount) * 100) + '%)...', 'info', 0);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      if (file.size === 0) {
        errors.push(file.name + ': 空のファイルです');
        continue;
      }
      if (file.size > Parser.MAX_FILE_SIZE_BYTES) {
        const maxMb = Math.round(Parser.MAX_FILE_SIZE_BYTES / (1024 * 1024));
        errors.push(file.name + ': サイズ超過 (上限' + maxMb + 'MB)');
        continue;
      }

      try {
        let buffer = await file.arrayBuffer();
        let extractedSets = [];
        if (Parser && typeof Parser.parseAllStoreSheets === 'function') {
          extractedSets = Parser.parseAllStoreSheets(buffer, file.name);
        } else {
          extractedSets = [Parser.parse(buffer, file.name)];
        }
        buffer = null; // バイナリバッファの参照を即時破棄してメモリ解放
        if (Array.isArray(extractedSets) && extractedSets.length > 0) {
          parsedSets.push(...extractedSets);
        }
      } catch (err) {
        errors.push(file.name + ': ' + (err.message || '形式不正'));
      }
    }

    if (sequence !== state.loadSequence[slot]) return;

    if (parsedSets.length === 0) {
      showStatus('読み込み失敗: ' + errors.join(' ／ '), 'error', 0);
      return;
    }

    const existingList = slot === 'main' ? state.rawMainFiles : state.rawCompareFiles;
    let addedCount = 0;
    let updatedCount = 0;

    parsedSets.forEach((newDs) => {
      const existingIdx = existingList.findIndex(
        (oldDs) => oldDs.meta.fileName && oldDs.meta.fileName === newDs.meta.fileName
      );
      if (existingIdx >= 0) {
        existingList[existingIdx] = newDs;
        updatedCount++;
      } else {
        existingList.push(newDs);
        addedCount++;
      }
    });

    // 店舗固有ファイルが検出された場合、該当店舗のプロファイルへ自動保存＆プロファイル登録
    try {
      const storeGroup = new Map();
      parsedSets.forEach((ds) => {
        if (!ds || !ds.meta) return;
        const sName = ds.meta.storeName || '';
        if (sName && sName !== '店舗名不明' && sName !== '全店' && (!Parser || !Parser.isGenericOrSystemSheet(sName))) {
          if (!storeGroup.has(sName)) storeGroup.set(sName, []);
          storeGroup.get(sName).push(ds);
        }
      });

      // ユーザーの店舗選択・プロファイルリストを勝手に増殖させず、既存プロファイルに名寄せして保存
      for (const [targetStore, storeFiles] of storeGroup.entries()) {
        const resolvedStore = Parser && typeof Parser.resolveStoreName === 'function'
          ? Parser.resolveStoreName(targetStore, state.profiles)
          : null;

        if (resolvedStore && HourlyStorage) {
          const prevSaved = await HourlyStorage.loadState(resolvedStore) || {};
          const prevFiles = (slot === 'main') ? (prevSaved.rawMainFiles || []) : (prevSaved.rawCompareFiles || []);
          const merged = [...prevFiles];
          storeFiles.forEach((newF) => {
            const idx = merged.findIndex((m) => m.meta && m.meta.fileName === newF.meta.fileName);
            if (idx >= 0) merged[idx] = newF;
            else merged.push(newF);
          });
          const toSave = {
            rawMainFiles: (slot === 'main') ? merged : (prevSaved.rawMainFiles || []),
            rawCompareFiles: (slot === 'compare') ? merged : (prevSaved.rawCompareFiles || []),
            aggMode: prevSaved.aggMode || state.aggMode,
            timeBands: prevSaved.timeBands || state.timeBands,
            visibility: prevSaved.visibility || state.visibility,
            sort: prevSaved.sort || state.sort
          };
          await HourlyStorage.saveState(toSave, resolvedStore);
        }
      }
    } catch (dispatchErr) {
      console.warn('[handleFiles] auto dispatch to profiles failed:', dispatchErr);
    }

    recomputeAggregates();
    updateDashboard();
    await persistCurrentState();

    if (state.currentViewMode === 'kanban') {
      await renderKanbanView();
    }

    // ファイル管理モーダルが開いていればリストも自動更新
    if (dom['file-manager-dialog'] && dom['file-manager-dialog'].open && activeFileManagerSlot === slot) {
      renderFileManagerList();
      if (dom['file-manager-title']) {
        dom['file-manager-title'].textContent =
          (slot === 'main' ? '分析データ' : '比較データ') + ' ファイル一覧 (' + existingList.length + '件)';
      }
    }

    const targetSet = slot === 'main' ? state.primary : state.compare;
    const slotName = slot === 'main' ? '分析データ' : '比較データ';
    let msg = slotName + 'に ' + parsedSets.length + 'ファイルを読み込みました（合計 ' + existingList.length + '件）: ' + targetSet.meta.dateLabel;
    if (updatedCount > 0 && addedCount > 0) {
      msg += ' （新規追加 ' + addedCount + '件 / 更新 ' + updatedCount + '件）';
    } else if (updatedCount > 0) {
      msg += ' （同名ファイルを更新 ' + updatedCount + '件）';
    } else if (existingList.length > parsedSets.length) {
      msg += ' （追加 ' + addedCount + '件）';
    }
    if (errors.length > 0) {
      msg += ' (※一部スキップ: ' + errors.join(', ') + ')';
      showStatus(msg, 'warning', 0);
    } else {
      showStatus(msg, 'success');
    }
  }

  function updateFilePill(slot, dataSet) {
    const isMain = slot === 'main';
    const pill = dom[isMain ? 'file-name-main' : 'file-name-compare'];
    if (!pill) return;

    if (!dataSet) {
      pill.textContent = isMain ? '分析: 未読込' : '比較: 未読込';
      pill.removeAttribute('title');
      pill.classList.add('hidden');
      return;
    }

    const prefix = isMain ? '分析: ' : '比較: ';
    const countText = dataSet.fileCount > 1 ? ' (' + dataSet.fileCount + '件)' : '';
    pill.textContent = prefix + dataSet.meta.dateLabel + ' ' + dataSet.meta.storeName + countText;
    pill.setAttribute(
      'title',
      (dataSet.fileCount > 1 ? 'クリックしてファイル一覧・個別クリアを開く\n' : 'クリックしてファイル情報を確認\n') +
      (dataSet.sourceFiles ? dataSet.sourceFiles.join('\n') : dataSet.meta.fileName)
    );
    pill.classList.remove('hidden');
  }

  function clearSlot(slot) {
    const isMain = slot === 'main';
    const rawFiles = isMain ? state.rawMainFiles : state.rawCompareFiles;
    if (rawFiles.length === 0) return;

    if (isMain) {
      state.rawMainFiles = [];
      state.primary = null;
    } else {
      state.rawCompareFiles = [];
      state.compare = null;
    }

    recomputeAggregates();
    updateDashboard();
    persistCurrentState();
    showStatus((isMain ? '分析データ' : '比較データ') + 'をクリアしました。', 'info');
  }

  // ---------------------------------------------------------------------------
  // ファイル管理ダイアログ (個別選択・クリア)
  // ---------------------------------------------------------------------------

  let activeFileManagerSlot = 'main';

  function setupFileManagerEvents() {
    if (dom['file-name-main']) {
      dom['file-name-main'].addEventListener('click', () => openFileManager('main'));
    }
    if (dom['file-name-compare']) {
      dom['file-name-compare'].addEventListener('click', () => openFileManager('compare'));
    }
    if (dom['btn-close-file-manager']) {
      dom['btn-close-file-manager'].addEventListener('click', closeFileManager);
    }
    if (dom['btn-file-manager-done']) {
      dom['btn-file-manager-done'].addEventListener('click', closeFileManager);
    }
    if (dom['btn-add-more-files']) {
      dom['btn-add-more-files'].addEventListener('click', () => {
        const input = activeFileManagerSlot === 'main' ? dom['file-input-main'] : dom['file-input-compare'];
        if (input) input.click();
      });
    }
    if (dom['file-manager-dialog']) {
      dom['file-manager-dialog'].addEventListener('click', (e) => {
        if (e.target === dom['file-manager-dialog']) closeFileManager();
      });
      dom['file-manager-dialog'].addEventListener('cancel', closeFileManager);
    }
    if (dom['cb-select-all-files']) {
      dom['cb-select-all-files'].addEventListener('change', (e) => {
        const list = dom['file-manager-list'];
        if (!list) return;
        const boxes = list.querySelectorAll('.file-item-cb');
        boxes.forEach((cb) => { cb.checked = e.target.checked; });
        updateSelectedDeleteButton();
      });
    }
    if (dom['btn-delete-selected-files']) {
      dom['btn-delete-selected-files'].addEventListener('click', removeSelectedFiles);
    }
    if (dom['btn-clear-slot-all']) {
      dom['btn-clear-slot-all'].addEventListener('click', clearSlotFromDialog);
    }
  }

  function openFileManager(slot) {
    const dialog = dom['file-manager-dialog'];
    if (!dialog) return;

    activeFileManagerSlot = slot;
    const isMain = slot === 'main';
    const rawFiles = isMain ? state.rawMainFiles : state.rawCompareFiles;
    if (!Array.isArray(rawFiles) || rawFiles.length === 0) return;

    const titleEl = dom['file-manager-title'];
    const subTitleEl = dom['file-manager-subtitle'];
    if (titleEl) {
      titleEl.textContent = (isMain ? '分析データ' : '比較データ') + ' ファイル一覧 (' + rawFiles.length + '件)';
    }
    if (subTitleEl) {
      subTitleEl.textContent = 'チェックしたファイルの一括削除、または行ごとの個別削除が可能です';
    }

    renderFileManagerList();

    if (dom['cb-select-all-files']) {
      dom['cb-select-all-files'].checked = false;
    }
    updateSelectedDeleteButton();

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeFileManager() {
    const dialog = dom['file-manager-dialog'];
    if (!dialog) return;
    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  function renderFileManagerList() {
    const list = dom['file-manager-list'];
    if (!list) return;
    list.replaceChildren();

    const isMain = activeFileManagerSlot === 'main';
    const rawFiles = isMain ? state.rawMainFiles : state.rawCompareFiles;

    if (rawFiles.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'file-manager-empty';
      empty.textContent = 'ファイルはありません。';
      list.appendChild(empty);
      return;
    }

    rawFiles.forEach((ds, index) => {
      const item = document.createElement('div');
      item.className = 'file-manager-item';

      const left = document.createElement('div');
      left.className = 'file-manager-item-left';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'file-item-cb';
      cb.dataset.index = String(index);
      cb.addEventListener('change', updateSelectedDeleteButton);

      const info = document.createElement('div');
      info.className = 'file-item-info';

      const name = document.createElement('div');
      name.className = 'file-item-name';
      name.textContent = ds.meta.fileName || ('ファイル ' + (index + 1));
      name.title = ds.meta.fileName || '';

      const meta = document.createElement('div');
      meta.className = 'file-item-meta';

      if (ds.meta.dateLabel) {
        const spanDate = document.createElement('span');
        spanDate.className = 'file-item-badge';
        spanDate.textContent = ds.meta.dateLabel;
        meta.appendChild(spanDate);
      }
      if (ds.meta.storeName) {
        const spanStore = document.createElement('span');
        spanStore.className = 'file-item-badge';
        spanStore.textContent = ds.meta.storeName;
        meta.appendChild(spanStore);
      }
      if (ds.totals && Fmt.isNum(ds.totals.sales)) {
        const spanSales = document.createElement('span');
        spanSales.className = 'file-item-badge';
        spanSales.textContent = '売上: ' + Fmt.yen(ds.totals.sales);
        meta.appendChild(spanSales);
      }
      if (ds.totals && Fmt.isNum(ds.totals.customers)) {
        const spanCust = document.createElement('span');
        spanCust.className = 'file-item-badge';
        spanCust.textContent = '客数: ' + Fmt.integer(ds.totals.customers, ' 人');
        meta.appendChild(spanCust);
      }

      info.append(name, meta);
      left.append(cb, info);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-remove-single-file';
      removeBtn.textContent = '削除';
      removeBtn.title = (ds.meta.fileName || 'このファイル') + ' を削除';
      removeBtn.addEventListener('click', () => {
        removeSingleFile(index);
      });

      item.append(left, removeBtn);
      list.appendChild(item);
    });
  }

  function updateSelectedDeleteButton() {
    const list = dom['file-manager-list'];
    const deleteBtn = dom['btn-delete-selected-files'];
    if (!list || !deleteBtn) return;

    const checkedBoxes = list.querySelectorAll('.file-item-cb:checked');
    const count = checkedBoxes.length;
    deleteBtn.disabled = count === 0;
    deleteBtn.textContent = count > 0 ? '選択したファイルを削除 (' + count + '件)' : '選択したファイルを削除';
  }

  function removeSingleFile(index) {
    const isMain = activeFileManagerSlot === 'main';
    const rawFiles = isMain ? state.rawMainFiles : state.rawCompareFiles;
    if (index < 0 || index >= rawFiles.length) return;

    const removedName = rawFiles[index].meta.fileName || 'ファイル';
    rawFiles.splice(index, 1);

    recomputeAggregates();
    updateDashboard();
    persistCurrentState();

    if (rawFiles.length === 0) {
      closeFileManager();
      showStatus((isMain ? '分析データ' : '比較データ') + 'のファイルをすべて削除しました。', 'info');
    } else {
      renderFileManagerList();
      if (dom['file-manager-title']) {
        dom['file-manager-title'].textContent =
          (isMain ? '分析データ' : '比較データ') + ' ファイル一覧 (' + rawFiles.length + '件)';
      }
      updateSelectedDeleteButton();
      showStatus(removedName + ' を削除しました。（残り ' + rawFiles.length + '件）', 'info');
    }
  }

  function removeSelectedFiles() {
    const list = dom['file-manager-list'];
    if (!list) return;

    const checkedBoxes = Array.from(list.querySelectorAll('.file-item-cb:checked'));
    if (checkedBoxes.length === 0) return;

    const isMain = activeFileManagerSlot === 'main';
    const rawFiles = isMain ? state.rawMainFiles : state.rawCompareFiles;

    const indicesToDelete = new Set(checkedBoxes.map((cb) => Number(cb.dataset.index)));
    const remaining = rawFiles.filter((_, idx) => !indicesToDelete.has(idx));

    if (isMain) {
      state.rawMainFiles = remaining;
    } else {
      state.rawCompareFiles = remaining;
    }

    recomputeAggregates();
    updateDashboard();
    persistCurrentState();

    const deletedCount = checkedBoxes.length;
    if (remaining.length === 0) {
      closeFileManager();
      showStatus((isMain ? '分析データ' : '比較データ') + 'のファイルをすべて削除しました。', 'info');
    } else {
      renderFileManagerList();
      if (dom['file-manager-title']) {
        dom['file-manager-title'].textContent =
          (isMain ? '分析データ' : '比較データ') + ' ファイル一覧 (' + remaining.length + '件)';
      }
      if (dom['cb-select-all-files']) dom['cb-select-all-files'].checked = false;
      updateSelectedDeleteButton();
      showStatus(deletedCount + '件のファイルを削除しました。（残り ' + remaining.length + '件）', 'info');
    }
  }

  function clearSlotFromDialog() {
    const isMain = activeFileManagerSlot === 'main';
    clearSlot(activeFileManagerSlot);
    closeFileManager();
  }

  // ---------------------------------------------------------------------------
  // 店舗プロファイル管理 (複数店舗同時並行分析 & ストレージ分離)
  // ---------------------------------------------------------------------------

  let profileDialogMode = 'add'; // 'add' | 'rename'

  function getHashProfile() {
    const hash = global.location.hash || '';
    const match = hash.match(/(?:^|[#&])store=([^&]+)/);
    if (match && match[1]) {
      try {
        const decoded = decodeURIComponent(match[1]).trim();
        if (decoded && decoded.length <= 30 && !/[\u0000-\u001F\u007F<>"'&]/.test(decoded)) {
          return decoded;
        }
      } catch (e) {
        // デコード失敗時は無視
      }
    }
    return null;
  }

  function setHashProfile(profileName) {
    if (!profileName) return;
    const newHash = '#store=' + encodeURIComponent(profileName);
    if (global.location.hash !== newHash) {
      global.history.replaceState(null, '', newHash);
    }
  }

  async function initProfiles() {
    if (!HourlyStorage) return;
    try {
      const profiles = await HourlyStorage.getProfiles();
      let list = Array.isArray(profiles) && profiles.length > 0 ? profiles : [HourlyStorage.DEFAULT_PROFILE_NAME];

      // ユーザーの手動追加の手間を省くためのシード店舗統合（ハードコードではなく追加の意味で永続化）:
      // 保存済み店舗が1店舗のみ、または店番付き店舗（^\d{3}-）が未反映の場合は、INITIAL_SEED_STORESの24店舗を自動追加・保存
      const hasStoreCode = list.some((p) => /^\d{3}-/.test(p));
      if (HourlyStorage.INITIAL_SEED_STORES && (list.length <= 1 || !hasStoreCode)) {
        list = Array.from(HourlyStorage.INITIAL_SEED_STORES);
        await HourlyStorage.saveProfiles(list);
      }

      state.profiles = list;

      const hashStore = getHashProfile();
      if (hashStore) {
        if (!state.profiles.includes(hashStore)) {
          state.profiles.push(hashStore);
          await HourlyStorage.saveProfiles(state.profiles);
        }
        state.currentProfile = hashStore;
      } else {
        state.currentProfile = state.profiles[0] || HourlyStorage.DEFAULT_PROFILE_NAME;
        setHashProfile(state.currentProfile);
      }

      renderProfileSelect();
    } catch (e) {
      console.warn('[HourlySales] failed to init profiles:', e);
    }
  }

  function cleanDuplicateProfiles(list) {
    if (!Array.isArray(list)) return [];
    const withCode = list.filter((p) => /^\d{2,4}-/.test(p));
    if (withCode.length === 0) return list;
    const cleaned = [];
    const seen = new Set();
    list.forEach((p) => {
      const trimmed = (p || '').trim();
      if (!trimmed) return;
      if (trimmed !== '全店' && !/^\d{2,4}-/.test(trimmed)) {
        const isDup = withCode.some((c) => Parser && typeof Parser.matchStoreName === 'function' ? Parser.matchStoreName(trimmed, c) : c.includes(trimmed));
        if (isDup) return;
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        cleaned.push(trimmed);
      }
    });
    return cleaned;
  }

  function renderProfileSelect() {
    const select = dom['select-store-profile'];
    if (!select) return;

    // 重複店舗（例: 012-夙川店 が存在するのに勝手に追加された 夙川店）を自動整理
    const cleaned = cleanDuplicateProfiles(state.profiles);
    if (cleaned.length !== state.profiles.length) {
      state.profiles = cleaned;
      if (HourlyStorage) HourlyStorage.saveProfiles(state.profiles).catch(() => { });
    }

    select.replaceChildren();

    state.profiles.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = p;
      if (p === state.currentProfile) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });
  }

  function setupProfileEvents() {
    const select = dom['select-store-profile'];
    if (select) {
      select.addEventListener('change', async () => {
        const nextProfile = select.value;
        if (nextProfile === state.currentProfile) return;
        await persistCurrentState();
        state.currentProfile = nextProfile;
        setHashProfile(state.currentProfile);
        await restorePersistedState();
        renderBandSettingsList();
        if (state.currentViewMode === 'kanban') {
          await renderKanbanView();
        }
        showStatus('店舗プロファイルを「' + state.currentProfile + '」に切り替えました。', 'info');
      });
    }

    if (dom['btn-add-store-profile']) {
      dom['btn-add-store-profile'].addEventListener('click', () => openProfileDialog('add'));
    }
    if (dom['btn-rename-store-profile']) {
      dom['btn-rename-store-profile'].addEventListener('click', () => openProfileDialog('rename'));
    }
    if (dom['btn-delete-store-profile']) {
      dom['btn-delete-store-profile'].addEventListener('click', openDeleteProfileDialog);
    }

    if (dom['btn-close-profile-dialog']) {
      dom['btn-close-profile-dialog'].addEventListener('click', closeProfileDialog);
    }
    if (dom['btn-cancel-profile-dialog']) {
      dom['btn-cancel-profile-dialog'].addEventListener('click', closeProfileDialog);
    }
    if (dom['btn-save-profile-dialog']) {
      dom['btn-save-profile-dialog'].addEventListener('click', handleSaveProfile);
    }

    const input = dom['input-profile-name'];
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleSaveProfile();
        } else if (e.key === 'Escape') {
          closeProfileDialog();
        }
      });
    }

    const dialog = dom['profile-dialog'];
    if (dialog) {
      dialog.addEventListener('click', (e) => {
        if (e.target === dialog) closeProfileDialog();
      });
      dialog.addEventListener('cancel', closeProfileDialog);
    }

    global.addEventListener('hashchange', async () => {
      const hashStore = getHashProfile();
      if (hashStore && hashStore !== state.currentProfile) {
        if (!state.profiles.includes(hashStore)) {
          state.profiles.push(hashStore);
          if (HourlyStorage) await HourlyStorage.saveProfiles(state.profiles);
        }
        await persistCurrentState();
        state.currentProfile = hashStore;
        renderProfileSelect();
        await restorePersistedState();
        renderBandSettingsList();
      }
    });
  }

  function openProfileDialog(mode) {
    profileDialogMode = mode;
    const dialog = dom['profile-dialog'];
    const title = dom['profile-dialog-title'];
    const input = dom['input-profile-name'];
    const err = dom['profile-error-message'];
    if (!dialog || !input) return;

    if (err) {
      err.textContent = '';
      err.classList.add('hidden');
    }

    if (mode === 'add') {
      if (title) title.textContent = '新規店舗プロファイルを追加';
      input.value = '';
    } else {
      if (title) title.textContent = '店舗プロファイル名を変更';
      input.value = state.currentProfile;
    }

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    input.focus();
  }

  function closeProfileDialog() {
    const dialog = dom['profile-dialog'];
    if (!dialog) return;
    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  async function handleSaveProfile() {
    const input = dom['input-profile-name'];
    if (!input) return;

    const rawName = input.value.trim();
    if (!rawName) {
      showProfileError('店舗名を入力してください。');
      return;
    }
    if (rawName.length > 30) {
      showProfileError('店舗名は30文字以内で入力してください。');
      return;
    }
    if (/[\u0000-\u001F\u007F<>"'&]/.test(rawName)) {
      showProfileError('店舗名に使用できない文字が含まれています。');
      return;
    }

    if (profileDialogMode === 'add') {
      if (state.profiles.includes(rawName)) {
        showProfileError('同名の店舗プロファイルが既に存在します。');
        return;
      }
      await persistCurrentState();
      state.profiles.push(rawName);
      if (HourlyStorage) await HourlyStorage.saveProfiles(state.profiles);
      state.currentProfile = rawName;
      setHashProfile(state.currentProfile);
      renderProfileSelect();
      closeProfileDialog();
      await restorePersistedState();
      renderBandSettingsList();
      showStatus('店舗プロファイル「' + rawName + '」を追加しました。', 'success');
    } else {
      const oldName = state.currentProfile;
      if (rawName === oldName) {
        closeProfileDialog();
        return;
      }
      if (state.profiles.includes(rawName)) {
        showProfileError('同名の店舗プロファイルが既に存在します。');
        return;
      }
      await persistCurrentState();
      if (HourlyStorage) {
        const currentData = await HourlyStorage.loadState(oldName);
        if (currentData) {
          await HourlyStorage.saveState(currentData, rawName);
        }
        await HourlyStorage.deleteProfile(oldName);
      }
      const idx = state.profiles.indexOf(oldName);
      if (idx !== -1) {
        state.profiles[idx] = rawName;
      } else {
        state.profiles.push(rawName);
      }
      if (HourlyStorage) await HourlyStorage.saveProfiles(state.profiles);
      state.currentProfile = rawName;
      setHashProfile(state.currentProfile);
      renderProfileSelect();
      closeProfileDialog();
      showStatus('店舗プロファイル名を「' + rawName + '」に変更しました。', 'success');
    }
  }

  function showProfileError(msg) {
    const err = dom['profile-error-message'];
    if (!err) return;
    err.textContent = msg;
    err.classList.remove('hidden');
  }

  function openDeleteProfileDialog() {
    if (state.profiles.length <= 1) {
      showStatus('これ以上店舗プロファイルを削除できません（最低1店舗必要です）。', 'warning');
      return;
    }
    const dialog = dom['delete-confirm-dialog'];
    const targetNameEl = dom['delete-target-store-name'];
    if (!dialog) return;

    if (targetNameEl) {
      targetNameEl.textContent = state.currentProfile;
    }

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeDeleteProfileDialog() {
    const dialog = dom['delete-confirm-dialog'];
    if (!dialog) return;
    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  async function executeDeleteProfile() {
    if (state.profiles.length <= 1) {
      closeDeleteProfileDialog();
      showStatus('これ以上店舗プロファイルを削除できません（最低1店舗必要です）。', 'warning');
      return;
    }
    const targetName = state.currentProfile;

    if (HourlyStorage) {
      await HourlyStorage.deleteProfile(targetName);
    }
    state.profiles = state.profiles.filter((p) => p !== targetName);
    state.currentProfile = state.profiles[0] || (HourlyStorage ? HourlyStorage.DEFAULT_PROFILE_NAME : 'デフォルト');
    setHashProfile(state.currentProfile);
    renderProfileSelect();
    closeDeleteProfileDialog();

    await restorePersistedState();
    renderBandSettingsList();

    if (state.currentViewMode === 'kanban') {
      await renderKanbanView();
    }

    showStatus('店舗プロファイル「' + targetName + '」を削除しました。', 'info');
  }

  function getSelectedResetTarget() {
    const dialog = dom['reset-confirm-dialog'];
    if (!dialog) return null;
    const checked = dialog.querySelector('input[name="reset-target-option"]:checked');
    if (!checked || typeof checked.value !== 'string') return null;
    return ALLOWED_RESET_TARGETS.includes(checked.value) ? checked.value : null;
  }

  function syncResetDialogSelectionUI() {
    const dialog = dom['reset-confirm-dialog'];
    if (!dialog) return;
    const target = getSelectedResetTarget();
    dialog.querySelectorAll('.reset-option-card').forEach((card) => {
      const radio = card.querySelector('input[name="reset-target-option"]');
      card.classList.toggle('is-selected', Boolean(radio && radio.checked));
    });
    const confirmBtn = dom['btn-confirm-reset-dialog'];
    if (confirmBtn && target && Object.hasOwn(RESET_CONFIRM_LABELS, target)) {
      confirmBtn.textContent = RESET_CONFIRM_LABELS[target];
    }
  }

  function setupResetDialogEvents() {
    if (dom['btn-close-reset-dialog']) {
      dom['btn-close-reset-dialog'].addEventListener('click', () => {
        if (!state.isResettingData) closeResetConfirmDialog();
      });
    }
    if (dom['btn-cancel-reset-dialog']) {
      dom['btn-cancel-reset-dialog'].addEventListener('click', () => {
        if (!state.isResettingData) closeResetConfirmDialog();
      });
    }
    if (dom['btn-confirm-reset-dialog']) {
      dom['btn-confirm-reset-dialog'].addEventListener('click', executeResetStoresData);
    }
    const dialog = dom['reset-confirm-dialog'];
    if (dialog) {
      dialog.querySelectorAll('input[name="reset-target-option"]').forEach((radio) => {
        radio.addEventListener('change', syncResetDialogSelectionUI);
      });
      dialog.addEventListener('click', (e) => {
        if (e.target === dialog && !state.isResettingData) {
          closeResetConfirmDialog();
        }
      });
      dialog.addEventListener('cancel', (e) => {
        if (state.isResettingData) {
          e.preventDefault();
        }
      });
    }
  }

  function openResetConfirmDialog() {
    if (state.isResettingData) return;
    const dialog = dom['reset-confirm-dialog'];
    const cancelBtn = dom['btn-cancel-reset-dialog'];
    if (!dialog) return;

    // 比較データ単体表示中のみ「比較データ」を初期選択、それ以外は「分析データ」を初期選択
    const defaultTarget = (!state.primary && Boolean(state.compare)) ? 'compare' : 'main';
    const defaultRadio = dom['radio-reset-' + defaultTarget];
    if (defaultRadio) {
      defaultRadio.checked = true;
    }
    syncResetDialogSelectionUI();

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    if (cancelBtn) cancelBtn.focus();
  }

  function closeResetConfirmDialog() {
    const dialog = dom['reset-confirm-dialog'];
    if (!dialog) return;
    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  /**
   * 選択された対象（分析データ / 比較データ / 両方）に応じて全店舗のスロットデータを一括削除
   * - 登録済み店舗名プロファイル一覧は保持
   * - IndexedDB/localStorage の全店舗データから対象スロットを完全消去
   * - メモリ上のデータセット・進行中読込シーケンスを更新し、即座にUIへ反映
   */
  async function executeResetStoresData() {
    if (state.isResettingData) return;
    const target = getSelectedResetTarget();
    if (!target) {
      showStatus('削除対象が正しく選択されていません。', 'error');
      return;
    }

    state.isResettingData = true;
    const confirmBtn = dom['btn-confirm-reset-dialog'];
    const cancelBtn = dom['btn-cancel-reset-dialog'];
    const closeBtn = dom['btn-close-reset-dialog'];
    if (confirmBtn) confirmBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    if (closeBtn) closeBtn.disabled = true;

    try {
      if (HourlyStorage) {
        if (typeof HourlyStorage.clearStoresDataByTarget === 'function') {
          await HourlyStorage.clearStoresDataByTarget(target);
        } else if (target === 'both' && typeof HourlyStorage.clearAllStoresData === 'function') {
          await HourlyStorage.clearAllStoresData();
        }
      }

      const clearMain = target === 'main' || target === 'both';
      const clearCompare = target === 'compare' || target === 'both';

      if (clearMain) {
        state.rawMainFiles = [];
        state.primary = null;
        state.loadSequence.main++;
        if (dom['file-input-main']) dom['file-input-main'].value = '';
        if (dom['file-manager-dialog'] && dom['file-manager-dialog'].open && activeFileManagerSlot === 'main') {
          closeFileManager();
        }
      }

      if (clearCompare) {
        state.rawCompareFiles = [];
        state.compare = null;
        state.loadSequence.compare++;
        if (dom['file-input-compare']) dom['file-input-compare'].value = '';
        if (dom['file-manager-dialog'] && dom['file-manager-dialog'].open && activeFileManagerSlot === 'compare') {
          closeFileManager();
        }
      }

      if (target === 'both') {
        state.sort = { key: 'hour', direction: 'asc' };
        state.activeRowIndex = null;
        state.timeBands = JSON.parse(JSON.stringify(DEFAULT_TIME_BANDS));
        renderBandSettingsList();
      }

      recomputeAggregates();
      updateDashboard();

      if (global.HourlyChart && typeof global.HourlyChart.destroyKanbanCharts === 'function') {
        global.HourlyChart.destroyKanbanCharts();
      }

      if (state.currentViewMode === 'kanban') {
        await renderKanbanView();
      } else {
        const kanbanGrid = dom['kanban-grid'];
        if (kanbanGrid) kanbanGrid.replaceChildren();
        const kanbanBadge = dom['kanban-store-count-badge'];
        if (kanbanBadge) {
          kanbanBadge.textContent = 'データ連携: 0店舗';
          kanbanBadge.classList.add('hidden');
        }
      }

      closeResetConfirmDialog();
      showStatus(RESET_COMPLETE_MESSAGES[target], 'info');
    } catch (err) {
      console.error('[executeResetStoresData] 一括削除エラー:', err);
      closeResetConfirmDialog();
      showStatus('データの一括削除中にエラーが発生しました。', 'error');
    } finally {
      state.isResettingData = false;
      if (confirmBtn) confirmBtn.disabled = false;
      if (cancelBtn) cancelBtn.disabled = false;
      if (closeBtn) closeBtn.disabled = false;
      syncResetDialogSelectionUI();
    }
  }

  /**
   * 表示ビューモード切り替え (個別店舗 / 全店同時比較カンバン)
   * @param {'single'|'kanban'} mode
   */
  async function switchViewMode(mode) {
    state.currentViewMode = mode === 'kanban' ? 'kanban' : 'single';

    const btnSingle = dom['btn-view-single'];
    const btnKanban = dom['btn-view-kanban'];
    const kanbanContainer = dom['kanban-view-container'];
    const kpiSection = document.querySelector('.kpi-grid');
    const chartCard = document.querySelector('.chart-card');
    const tableContainer = dom['table-container'];
    const btnToggleTable = dom['btn-toggle-table'];

    if (state.currentViewMode === 'kanban') {
      if (btnSingle) {
        btnSingle.classList.remove('active');
        btnSingle.setAttribute('aria-selected', 'false');
      }
      if (btnKanban) {
        btnKanban.classList.add('active');
        btnKanban.setAttribute('aria-selected', 'true');
      }

      if (kpiSection) kpiSection.classList.add('hidden');
      if (chartCard) chartCard.classList.add('hidden');
      if (tableContainer) tableContainer.classList.add('hidden');
      if (btnToggleTable) btnToggleTable.style.display = 'none';
      if (kanbanContainer) kanbanContainer.classList.remove('hidden');

      // カンバンビュー切り替え前に現在の店舗データを確実にIndexedDBに同期
      await persistCurrentState();
      await renderKanbanView();
    } else {
      if (btnSingle) {
        btnSingle.classList.add('active');
        btnSingle.setAttribute('aria-selected', 'true');
      }
      if (btnKanban) {
        btnKanban.classList.remove('active');
        btnKanban.setAttribute('aria-selected', 'false');
      }

      if (kanbanContainer) kanbanContainer.classList.add('hidden');
      if (kpiSection) kpiSection.classList.remove('hidden');
      if (chartCard) chartCard.classList.remove('hidden');
      if (btnToggleTable) btnToggleTable.style.display = '';

      updateDashboard();
    }
  }

  /**
   * 指定した店舗プロファイルの個別店舗ビューへ切り替え（動的リンク・ハードコード完全排除）
   * @param {string} targetStoreName - 移動先店舗名
   */
  async function selectStoreAndSwitchToSingleView(targetStoreName) {
    if (!targetStoreName || typeof targetStoreName !== 'string') return;
    const cleanName = targetStoreName.trim();
    if (!cleanName) return;

    // 既存店舗プロファイルへの名寄せを優先
    const resolvedName = (Parser && typeof Parser.resolveStoreName === 'function')
      ? (Parser.resolveStoreName(cleanName, state.profiles) || cleanName)
      : cleanName;

    if (!state.profiles.includes(resolvedName)) {
      state.profiles.push(resolvedName);
      if (HourlyStorage) {
        await HourlyStorage.saveProfiles(state.profiles);
      }
    }

    // 現在の店舗データを確実にIndexedDBに退避
    await persistCurrentState();

    // 対象店舗へプロファイル切り替え
    state.currentProfile = resolvedName;
    setHashProfile(state.currentProfile);
    renderProfileSelect();

    // 対象店舗の保存データを復元
    await restorePersistedState();
    renderBandSettingsList();

    // 個別店舗ビューへ切り替え
    await switchViewMode('single');

    showStatus('店舗「' + cleanName + '」の個別店舗ビューを表示しました。', 'info');
  }

  /**
   * 登録店舗の2列カンバンビューを描画
   * - データが入っている店舗のみを2列カンバンビューで表示（空カードはスキップ）
   * - 各カードのヘッダーは各店舗名のみ表示（余計なチップや表は不要）
   * - ユーザーが追加した店舗プロファイルを「追加された順番」で表示
   * - データ連携店舗数バッジ（#kanban-store-count-badge）のゼロ同期
   * - データ0件時はプレースホルダーを表示
   */
  async function renderKanbanView() {
    const kanbanGrid = dom['kanban-grid'];
    if (!kanbanGrid) return;

    if (global.HourlyChart && typeof global.HourlyChart.destroyKanbanCharts === 'function') {
      global.HourlyChart.destroyKanbanCharts();
    }

    while (kanbanGrid.firstChild) {
      kanbanGrid.removeChild(kanbanGrid.firstChild);
    }

    const badgeEl = dom['kanban-store-count-badge'];
    if (badgeEl) {
      badgeEl.textContent = 'データ連携: 0店舗';
      badgeEl.classList.add('hidden');
    }

    const persistedMap = Object.create(null);
    let hasPersistedData = false;
    if (HourlyStorage) {
      try {
        const allPersisted = await HourlyStorage.loadAllProfilesState();
        if (Array.isArray(allPersisted)) {
          allPersisted.forEach((item) => {
            if (item && item.state) {
              let prim = item.state.primary;
              let comp = item.state.compare;

              // primary/compare が未保存の場合は rawMainFiles/rawCompareFiles から集約復元
              if (!prim && Array.isArray(item.state.rawMainFiles) && item.state.rawMainFiles.length > 0 && Parser && typeof Parser.aggregate === 'function') {
                try {
                  prim = Parser.aggregate(item.state.rawMainFiles, item.state.aggMode || 'sum');
                } catch (ex) {
                  prim = null;
                }
              }
              if (!comp && Array.isArray(item.state.rawCompareFiles) && item.state.rawCompareFiles.length > 0 && Parser && typeof Parser.aggregate === 'function') {
                try {
                  comp = Parser.aggregate(item.state.rawCompareFiles, item.state.aggMode || 'sum');
                } catch (ex) {
                  comp = null;
                }
              }

              const hasData = Boolean(
                (prim && Array.isArray(prim.slots) && prim.slots.length > 0) ||
                (comp && Array.isArray(comp.slots) && comp.slots.length > 0)
              );
              if (hasData) {
                hasPersistedData = true;
                persistedMap[item.profileName] = {
                  primary: prim,
                  compare: comp,
                  rawMainFiles: item.state.rawMainFiles,
                  rawCompareFiles: item.state.rawCompareFiles
                };
              }
            }
          });
        }
      } catch (e) {
        console.warn('[renderKanbanView] loadAllProfilesState failed:', e);
      }
    }

    const currentHasData = Boolean(
      (state.primary && Array.isArray(state.primary.slots)) ||
      (state.compare && Array.isArray(state.compare.slots))
    );
    if (currentHasData) {
      persistedMap[state.currentProfile] = {
        primary: state.primary,
        compare: state.compare,
        rawMainFiles: state.rawMainFiles,
        rawCompareFiles: state.rawCompareFiles
      };
    }

    const hasAnyData = hasPersistedData || currentHasData;

    if (!hasAnyData) {
      if (badgeEl) {
        badgeEl.textContent = 'データ連携: 0店舗';
        badgeEl.classList.add('hidden');
      }
      const ph = document.createElement('div');
      ph.className = 'kanban-placeholder';
      const icon = document.createElement('div');
      icon.className = 'kanban-placeholder-icon';
      icon.textContent = '📊';
      const p1 = document.createElement('p');
      p1.className = 'placeholder-text';
      p1.textContent = 'CSVまたはExcelファイルをアップロードすると、比較グラフが2列カンバンビューで表示されます';
      const p2 = document.createElement('p');
      p2.className = 'placeholder-subtext';
      p2.textContent = '画面右上の「分析データアップロード」「比較データアップロード」からファイルを選択、または店舗ごとにアップロードしてください';
      ph.appendChild(icon);
      ph.appendChild(p1);
      ph.appendChild(p2);
      kanbanGrid.appendChild(ph);
      return;
    }

    const storeNames = [];
    const seenStores = new Set();

    function addStore(name) {
      if (!name || typeof name !== 'string') return;
      const trimmed = name.trim();
      if (!trimmed || trimmed === '空店舗') return;
      if (!seenStores.has(trimmed)) {
        seenStores.add(trimmed);
        storeNames.push(trimmed);
      }
    }

    if (Array.isArray(state.profiles)) {
      state.profiles.forEach((p) => addStore(p));
    }
    Object.keys(persistedMap).forEach((k) => addStore(k));

    if (storeNames.length === 0) {
      addStore(HourlyStorage ? HourlyStorage.DEFAULT_PROFILE_NAME : 'デフォルト');
    }

    // 全プロファイルおよびメモリ上に存在する全ファイルプールを統合
    const allMainFilesPool = [];
    const allCompareFilesPool = [];
    if (Array.isArray(state.rawMainFiles)) allMainFilesPool.push(...state.rawMainFiles);
    if (Array.isArray(state.rawCompareFiles)) allCompareFilesPool.push(...state.rawCompareFiles);
    Object.values(persistedMap).forEach((p) => {
      if (Array.isArray(p.rawMainFiles)) allMainFilesPool.push(...p.rawMainFiles);
      if (Array.isArray(p.rawCompareFiles)) allCompareFilesPool.push(...p.rawCompareFiles);
    });

    let storesWithDataCount = 0;

    storeNames.forEach((storeName) => {
      let primaryData = null;
      let compareData = null;

      // 1. 店舗固有プロファイルに保存されたデータ（persistedMap[storeName]）を最優先で照合
      let saved = persistedMap[storeName];
      if (!saved && Parser && typeof Parser.matchStoreName === 'function' && storeName !== '全店') {
        for (const k in persistedMap) {
          if (k !== '全店' && Parser.matchStoreName(k, storeName)) {
            saved = persistedMap[k];
            break;
          }
        }
      }

      if (saved) {
        if (saved.primary && Array.isArray(saved.primary.slots)) {
          primaryData = saved.primary;
        }
        if (saved.compare && Array.isArray(saved.compare.slots)) {
          compareData = saved.compare;
        }
      }

      // 2. 各ファイルプールからこの storeName に合致するファイルを厳密抽出
      const filterForStore = (files) => {
        if (!Array.isArray(files) || files.length === 0) return [];
        return files.filter((f) => {
          if (!f || !f.meta) return false;
          const sName = f.meta.storeName || '';
          const fName = f.meta.fileName || '';
          if (storeName === '全店') {
            return sName === '全店' || sName === '全店舗' || sName.includes('全社') || fName.includes('全店') || fName.includes('全店舗') || fName.includes('全社');
          }
          if (Parser && typeof Parser.matchStoreName === 'function') {
            return Parser.matchStoreName(sName, storeName) || Parser.matchStoreName(fName, storeName);
          }
          return sName === storeName || fName.includes(storeName);
        });
      };

      const dedupe = (files) => {
        const seen = new Set();
        return files.filter((f) => {
          const k = (f.meta && f.meta.fileName) ? (f.meta.fileName + (f.meta.storeName || '')) : JSON.stringify(f.meta || f.slots);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      };

      if (!primaryData) {
        const storeMainFiles = dedupe(filterForStore(allMainFilesPool));
        if (storeMainFiles.length > 0 && Parser && typeof Parser.aggregate === 'function') {
          try {
            primaryData = Parser.aggregate(storeMainFiles, state.aggMode || 'sum');
          } catch (e) {
            primaryData = null;
          }
        }
      }

      if (!compareData) {
        const storeCompareFiles = dedupe(filterForStore(allCompareFilesPool));
        if (storeCompareFiles.length > 0 && Parser && typeof Parser.aggregate === 'function') {
          try {
            compareData = Parser.aggregate(storeCompareFiles, state.aggMode || 'sum');
          } catch (e) {
            compareData = null;
          }
        }
      }

      // 3. 全店カードへの合算補完（複数店舗データが存在する場合のみ集約描画）
      if (storeName === '全店') {
        const distinctStores = new Set(allMainFilesPool.map((f) => f.meta?.storeName).filter((s) => s && s !== '店舗名不明' && s !== '全店' && s !== '全店舗'));
        if (!primaryData && distinctStores.size > 1 && Parser && typeof Parser.aggregate === 'function') {
          try {
            primaryData = Parser.aggregate(dedupe(allMainFilesPool), state.aggMode || 'sum');
          } catch (e) { }
        }
        const distinctCompareStores = new Set(allCompareFilesPool.map((f) => f.meta?.storeName).filter((s) => s && s !== '店舗名不明' && s !== '全店' && s !== '全店舗'));
        if (!compareData && distinctCompareStores.size > 1 && Parser && typeof Parser.aggregate === 'function') {
          try {
            compareData = Parser.aggregate(dedupe(allCompareFilesPool), state.aggMode || 'sum');
          } catch (e) { }
        }
      }

      // 4. 現在メモリ上の選択中プロファイル（state.primary）の適用
      // ※ storeName が現在プロファイルと真に一致する場合のみ限定採用（他店舗カードへの漏洩は完全禁止）
      const isCurrentStore = (storeName === state.currentProfile) ||
        (storeName !== '全店' && state.currentProfile !== '全店' && Parser && typeof Parser.matchStoreName === 'function' && Parser.matchStoreName(storeName, state.currentProfile));

      if (isCurrentStore) {
        if (!primaryData && state.primary) {
          const pStore = state.primary.meta ? state.primary.meta.storeName : '';
          if (!pStore || pStore === '店舗名不明' || Parser.matchStoreName(pStore, storeName)) {
            primaryData = state.primary;
          }
        }
        if (!compareData && state.compare) {
          const cStart = state.compare.meta ? state.compare.meta.storeName : '';
          if (!cStart || cStart === '店舗名不明' || Parser.matchStoreName(cStart, storeName)) {
            compareData = state.compare;
          }
        }
      }

      const hasStoreData = Boolean(
        (primaryData && Array.isArray(primaryData.slots)) ||
        (compareData && Array.isArray(compareData.slots))
      );

      if (!hasStoreData) return;

      storesWithDataCount++;

      const card = document.createElement('div');
      card.className = 'kanban-card has-data clickable-card';
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-label', storeName + ' の個別店舗ビューを表示');
      card.setAttribute('title', 'クリックして「' + storeName + '」の個別店舗ビューを表示');

      // クリックイベントで個別店舗ビューへ動的リンク遷移（ハードコード完全排除）
      card.addEventListener('click', (e) => {
        selectStoreAndSwitchToSingleView(storeName);
      });

      // キーボード操作対応 (Enter / Space)
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectStoreAndSwitchToSingleView(storeName);
        }
      });

      const header = document.createElement('div');
      header.className = 'kanban-card-header';

      // 店舗名と時間累計対比バッジ（売上対比・客数対比）のコンテナ
      const titleWrap = document.createElement('div');
      titleWrap.className = 'kanban-title-wrap';

      const title = document.createElement('h4');
      title.className = 'kanban-store-title';
      title.textContent = storeName;

      // リンク移動アイコン（SVG）の安全な生成
      const linkIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      linkIcon.setAttribute('class', 'kanban-store-link-icon');
      linkIcon.setAttribute('width', '13');
      linkIcon.setAttribute('height', '13');
      linkIcon.setAttribute('viewBox', '0 0 24 24');
      linkIcon.setAttribute('fill', 'none');
      linkIcon.setAttribute('stroke', 'currentColor');
      linkIcon.setAttribute('stroke-width', '2');
      linkIcon.setAttribute('stroke-linecap', 'round');
      linkIcon.setAttribute('stroke-linejoin', 'round');
      linkIcon.setAttribute('aria-hidden', 'true');
      const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p1.setAttribute('d', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6');
      const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      p2.setAttribute('points', '15 3 21 3 21 9');
      const p3 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      p3.setAttribute('x1', '10');
      p3.setAttribute('y1', '14');
      p3.setAttribute('x2', '21');
      p3.setAttribute('y2', '3');
      linkIcon.appendChild(p1);
      linkIcon.appendChild(p2);
      linkIcon.appendChild(p3);
      title.appendChild(linkIcon);

      titleWrap.appendChild(title);

      // 時間累計の売上対比と客数対比を算出（現時間帯までの累計）
      const { curSlot, cmpSlot } = getCutoffCumContext(primaryData, compareData);

      const curSales = curSlot && Fmt.isNum(curSlot.cumSales) ? curSlot.cumSales : (primaryData && primaryData.totals ? primaryData.totals.sales : null);
      const curCust = curSlot && Fmt.isNum(curSlot.cumCustomers) ? curSlot.cumCustomers : (primaryData && primaryData.totals ? primaryData.totals.customers : null);

      const cmpSales = cmpSlot && Fmt.isNum(cmpSlot.cumSales) ? cmpSlot.cumSales : (!curSlot && compareData && compareData.totals ? compareData.totals.sales : null);
      const cmpCust = cmpSlot && Fmt.isNum(cmpSlot.cumCustomers) ? cmpSlot.cumCustomers : (!curSlot && compareData && compareData.totals ? compareData.totals.customers : null);

      const createStatBadge = (label, curVal, cmpVal, isYen = false) => {
        const badge = document.createElement('span');
        badge.className = 'kanban-stat-badge badge-neutral';

        if (Fmt.isNum(curVal) && Fmt.isNum(cmpVal) && cmpVal > 0) {
          const r = Fmt.ratio(curVal, cmpVal);
          if (Fmt.isNum(r)) {
            const diff = r - 100;
            const tone = diff > 0 ? 'badge-up' : (diff < 0 ? 'badge-down' : 'badge-neutral');
            badge.className = 'kanban-stat-badge ' + tone;
            badge.textContent = label + ' ' + Fmt.ratioText(r);
            const curStr = isYen ? Fmt.yen(curVal) : Fmt.integer(curVal, '人');
            const cmpStr = isYen ? Fmt.yen(cmpVal) : Fmt.integer(cmpVal, '人');
            const timeStr = curSlot ? '（〜' + curSlot.label + '）' : '';
            badge.setAttribute('title', label + ' ' + timeStr + '\n分析: ' + curStr + ' ／ 比較: ' + cmpStr);
            return badge;
          }
        }

        badge.textContent = label + ' -';
        return badge;
      };

      const badgesWrap = document.createElement('div');
      badgesWrap.className = 'kanban-stats-badges';
      badgesWrap.appendChild(createStatBadge('売上対比', curSales, cmpSales, true));
      badgesWrap.appendChild(createStatBadge('客数対比', curCust, cmpCust, false));
      titleWrap.appendChild(badgesWrap);

      header.appendChild(titleWrap);

      const tag = document.createElement('span');
      tag.className = 'kanban-store-tag tag-ready';
      tag.textContent = '連携済';
      header.appendChild(tag);

      card.appendChild(header);

      const chartWrapper = document.createElement('div');
      chartWrapper.className = 'kanban-chart-wrapper';

      const canvas = document.createElement('canvas');
      canvas.className = 'kanban-chart-canvas';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', storeName + ' 時間帯別売上・客数グラフ');
      chartWrapper.appendChild(canvas);

      card.appendChild(chartWrapper);
      kanbanGrid.appendChild(card);

      // グラフラッパーおよびキャンバスへの明示的クリック連携
      const handleStoreSelect = (e) => {
        if (e) e.stopPropagation();
        selectStoreAndSwitchToSingleView(storeName);
      };
      chartWrapper.addEventListener('click', handleStoreSelect);
      canvas.addEventListener('click', handleStoreSelect);

      if (global.HourlyChart && typeof global.HourlyChart.renderKanbanChart === 'function') {
        global.HourlyChart.renderKanbanChart(canvas, primaryData, compareData, () => {
          selectStoreAndSwitchToSingleView(storeName);
        });
      }
    });

    if (storesWithDataCount === 0) {
      const ph = document.createElement('div');
      ph.className = 'kanban-placeholder';
      const icon = document.createElement('div');
      icon.className = 'kanban-placeholder-icon';
      icon.textContent = '📊';
      const p1 = document.createElement('p');
      p1.className = 'placeholder-text';
      p1.textContent = '現在、売上データが読み込まれている店舗がありません';
      const p2 = document.createElement('p');
      p2.className = 'placeholder-subtext';
      p2.textContent = '画面右上の「分析データアップロード」「比較データアップロード」からファイルを選択、または店舗ごとにアップロードしてください';
      ph.appendChild(icon);
      ph.appendChild(p1);
      ph.appendChild(p2);
      kanbanGrid.appendChild(ph);
    }

    if (badgeEl) {
      if (storesWithDataCount > 0) {
        badgeEl.textContent = 'データ連携: ' + storesWithDataCount + '店舗';
        badgeEl.classList.remove('hidden');
      } else {
        badgeEl.textContent = 'データ連携: 0店舗';
        badgeEl.classList.add('hidden');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // ダッシュボード描画
  // ---------------------------------------------------------------------------

  function updateDashboard() {
    const primary = state.primary;
    const compare = state.compare;
    const hasPrimary = Boolean(primary);
    const hasCompare = Boolean(compare);
    const hasBoth = hasPrimary && hasCompare;
    const hasData = hasPrimary || hasCompare;

    dom['chart-placeholder'].classList.toggle('hidden', hasData);
    dom['main-chart-canvas'].classList.toggle('hidden', !hasData);
    dom['share-section'].classList.toggle('hidden', !hasData);
    dom['compare-legend'].classList.toggle('hidden', !hasCompare);
    if (dom['legend-main-label'] && dom['legend-main-label'].parentElement) {
      dom['legend-main-label'].parentElement.classList.toggle('hidden', !hasPrimary);
    }
    dom['btn-export-png'].disabled = !hasData;

    if (dom['chip-sales-main']) {
      dom['chip-sales-main'].classList.toggle('hidden', !hasPrimary);
      dom['chip-sales-main'].textContent = hasBoth ? '売上（分析）' : '売上';
    }
    if (dom['chip-sales-compare']) {
      dom['chip-sales-compare'].classList.toggle('hidden', !hasCompare);
      dom['chip-sales-compare'].textContent = '売上（比較）';
    }

    if (dom['table-view-toggle']) {
      dom['table-view-toggle'].classList.toggle('hidden', !hasBoth);
    }
    if (hasBoth) {
      const isCmpView = state.tableView === 'compare';
      if (dom['btn-table-view-primary']) dom['btn-table-view-primary'].classList.toggle('active', !isCmpView);
      if (dom['btn-table-view-compare']) dom['btn-table-view-compare'].classList.toggle('active', isCmpView);
      if (dom['table-main-title']) {
        dom['table-main-title'].textContent = isCmpView ? '時間帯別 実績一覧（比較データ）' : '時間帯別 実績一覧（分析データ）';
      }
    } else if (hasCompare) {
      if (dom['table-main-title']) dom['table-main-title'].textContent = '時間帯別 実績一覧（比較データ）';
    } else {
      state.tableView = 'primary';
      if (dom['btn-table-view-primary']) dom['btn-table-view-primary'].classList.add('active');
      if (dom['btn-table-view-compare']) dom['btn-table-view-compare'].classList.remove('active');
      if (dom['table-main-title']) dom['table-main-title'].textContent = '時間帯別データ一覧';
    }

    if (!hasData) {
      HourlyChart.destroyAll();
      resetKpis();
      renderTableHeader();
      renderEmptyTable();
      dom['chart-sub-title'].textContent = '08:00 〜 23:00 / CSVまたはExcelを読み込むと表示されます';
      return;
    }

    updateTitles(primary, compare);
    renderKpis(primary, compare);
    HourlyChart.renderMain(dom['main-chart-canvas'], dom['chart-tooltip'], primary, compare, state.visibility, setActiveRow);
    syncDiscountChipAvailability(primary, compare);
    renderShareBar(primary, compare);
    renderTableHeader();
    renderTable();
  }

  function updateTitles(primary, compare) {
    const modeLabel = state.aggMode === 'avg' ? '【時間帯平均】' : '【時間帯合算】';
    let subtitle = '';
    if (primary) {
      subtitle = modeLabel + ' ' + primary.meta.dateLabel + ' ' + primary.meta.storeName + ' ／ 08:00 〜 23:00';
      if (primary.fileCount > 1) subtitle += ' (' + primary.fileCount + 'ファイル)';
      if (compare) {
        subtitle += ' ／ 比較: ' + compare.meta.dateLabel + ' ' + compare.meta.storeName + (compare.fileCount > 1 ? ' (' + compare.fileCount + '件)' : '');
      }
    } else if (compare) {
      subtitle = modeLabel + ' 比較: ' + compare.meta.dateLabel + ' ' + compare.meta.storeName + ' ／ 08:00 〜 23:00';
      if (compare.fileCount > 1) subtitle += ' (' + compare.fileCount + '件)';
    }
    dom['chart-sub-title'].textContent = subtitle;
    dom['legend-main-label'].textContent = primary
      ? '分析: ' + primary.meta.dateLabel + ' ' + primary.meta.storeName + (primary.fileCount > 1 ? ' (' + primary.fileCount + '件)' : '')
      : '分析データ';
    dom['legend-compare-label'].textContent = compare
      ? '比較: ' + compare.meta.dateLabel + ' ' + compare.meta.storeName + (compare.fileCount > 1 ? ' (' + compare.fileCount + '件)' : '')
      : '比較データ';
  }

  function syncDiscountChipAvailability(primary, compare) {
    const chip = document.querySelector('.metric-chip[data-metric="discount"]');
    if (!chip) return;
    const hasDiscount = Boolean((primary && primary.hasDiscountColumn) || (compare && compare.hasDiscountColumn));
    chip.disabled = !hasDiscount;
    chip.title = hasDiscount ? '' : 'このデータには値引列がありません';
  }

  function setTextWithPop(id, text) {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = text;
    node.classList.remove('value-updated');
    void node.offsetWidth;
    node.classList.add('value-updated');
  }

  function setText(id, text) {
    const node = document.getElementById(id);
    if (node) node.textContent = text;
  }

  function setCompareText(id, text) {
    const node = document.getElementById(id);
    if (!node) return;
    node.replaceChildren();
    if (!text) {
      node.classList.add('hidden');
      return;
    }
    const tag = document.createElement('span');
    tag.className = 'kpi-compare-tag';
    tag.textContent = '[比較]';
    const val = document.createElement('span');
    val.className = 'kpi-compare-num';
    val.textContent = ' ' + text;
    node.append(tag, val);
    node.classList.remove('hidden');
  }

  function getCutoffCumContext(primaryDS, compareDS) {
    let curSlot = null;
    if (primaryDS && Array.isArray(primaryDS.slots)) {
      for (let i = primaryDS.slots.length - 1; i >= 0; i--) {
        if (primaryDS.slots[i] && primaryDS.slots[i].hasData) {
          curSlot = primaryDS.slots[i];
          break;
        }
      }
    }

    let cmpSlot = null;
    if (compareDS && Array.isArray(compareDS.slots)) {
      if (curSlot) {
        const cutoffHour = curSlot.hour;
        for (let i = compareDS.slots.length - 1; i >= 0; i--) {
          const s = compareDS.slots[i];
          if (s && s.hasData && s.hour <= cutoffHour) {
            cmpSlot = s;
            break;
          }
        }
      } else {
        for (let i = compareDS.slots.length - 1; i >= 0; i--) {
          if (compareDS.slots[i] && compareDS.slots[i].hasData) {
            cmpSlot = compareDS.slots[i];
            break;
          }
        }
      }
    }

    return { curSlot, cmpSlot };
  }

  function setKpiRatioValue(id, cur, base) {
    const node = document.getElementById(id);
    if (!node) return;
    node.replaceChildren();

    const r = Fmt.ratio(cur, base);
    let toneClass = 'kpi-ratio-neutral';
    if (Fmt.isNum(r) && r !== 100) {
      toneClass = r > 100 ? 'kpi-ratio-up' : 'kpi-ratio-down';
    }
    node.className = 'kpi-value ' + toneClass;

    const prefix = document.createElement('span');
    prefix.className = 'kpi-ratio-prefix';
    prefix.textContent = '比較比';

    const ratioSpan = document.createElement('span');
    ratioSpan.textContent = Fmt.ratioText(r);

    node.append(prefix, ratioSpan);
    node.classList.remove('value-updated');
    void node.offsetWidth;
    node.classList.add('value-updated');
  }

  function resetKpiValueClass(id) {
    const node = document.getElementById(id);
    if (node) {
      node.className = 'kpi-value';
    }
  }

  function setActualAndCompareText(id, actualText, diffValue, formatDiffFn, compareText) {
    const node = document.getElementById(id);
    if (!node) return;
    node.replaceChildren();
    node.className = 'kpi-compare-val kpi-actual-block';

    const actualRow = document.createElement('div');
    actualRow.className = 'kpi-actual-row';

    const actualMain = document.createElement('span');
    actualMain.className = 'kpi-actual-main';
    actualMain.textContent = actualText;
    actualRow.appendChild(actualMain);

    if (Fmt.isNum(diffValue)) {
      const diffBadge = document.createElement('span');
      let tone = 'badge-neutral';
      if (diffValue > 0) tone = 'badge-up';
      else if (diffValue < 0) tone = 'badge-down';
      diffBadge.className = 'kpi-badge kpi-diff-badge ' + tone;
      const sign = diffValue > 0 ? '+' : (diffValue < 0 ? '▲' : '');
      diffBadge.textContent = sign + formatDiffFn(Math.abs(diffValue));
      actualRow.appendChild(diffBadge);
    }

    node.appendChild(actualRow);

    if (compareText) {
      const compareRow = document.createElement('div');
      compareRow.className = 'kpi-compare-subrow';
      const tag = document.createElement('span');
      tag.className = 'kpi-compare-tag';
      tag.textContent = '[比較]';
      const val = document.createElement('span');
      val.className = 'kpi-compare-num';
      val.textContent = ' ' + compareText;
      compareRow.append(tag, val);
      node.appendChild(compareRow);
    }

    node.classList.remove('hidden');
  }

  function hideCompareText(id) {
    const node = document.getElementById(id);
    if (!node) return;
    node.replaceChildren();
    node.className = 'kpi-compare-val hidden';
  }

  function renderBadge(slotId, numericDiff, text, goodDirection) {
    const slotNode = document.getElementById(slotId);
    if (!slotNode) return;
    slotNode.replaceChildren();
    if (text === null) return;
    const badge = document.createElement('span');
    let tone = 'badge-neutral';
    if (Fmt.isNum(numericDiff) && numericDiff !== 0) {
      const isGood = goodDirection === 'up' ? numericDiff > 0 : numericDiff < 0;
      tone = isGood ? 'badge-up' : 'badge-down';
    }
    badge.className = 'kpi-badge ' + tone;
    badge.textContent = text;
    slotNode.appendChild(badge);
  }

  // ---------------------------------------------------------------------------
  // KPI レンダリング (時間帯別最適化 6枚構成)
  // ---------------------------------------------------------------------------

  function renderKpis(primary, compare) {
    const baseDS = primary || compare;
    if (!baseDS) return;
    const isCompareOnly = !primary && Boolean(compare);
    const hasBoth = Boolean(primary && compare);
    const t = baseDS.totals;
    const peak = t.peak;
    const isAvg = state.aggMode === 'avg';
    const compareSuffix = isCompareOnly ? '（比較）' : '';

    // 1. 売上実績
    if (dom['kpi-sales-label']) dom['kpi-sales-label'].textContent = (isAvg ? '平均売上実績' : '売上合計実績') + compareSuffix;
    if (!hasBoth) {
      resetKpiValueClass('kpi-sales');
      setTextWithPop('kpi-sales', Fmt.yen(t.sales));
    }
    setText('kpi-sales-sub', peak.sales ? 'ピーク ' + peak.sales.label + '（' + Fmt.yen(peak.sales.value) + '）' : 'ピーク時間帯: -');

    // 2. 客数実績
    if (dom['kpi-customers-label']) dom['kpi-customers-label'].textContent = (isAvg ? '平均客数実績' : '客数合計実績') + compareSuffix;
    if (!hasBoth) {
      resetKpiValueClass('kpi-customers');
      setTextWithPop('kpi-customers', Fmt.integer(t.customers, ' 人'));
    }
    setText('kpi-customers-sub', peak.customers ? 'ピーク ' + peak.customers.label + '（' + Fmt.integer(peak.customers.value, '人') + '）' : 'ピーク時間帯: -');

    // 3. 打数実績
    if (dom['kpi-items-label']) dom['kpi-items-label'].textContent = (isAvg ? '平均買上打数' : '買上打数合計') + compareSuffix;
    if (!hasBoth) {
      resetKpiValueClass('kpi-items');
      setTextWithPop('kpi-items', Fmt.integer(t.items, ' 打数'));
    }
    setText('kpi-items-sub', '買上打数: ' + Fmt.decimal(t.itemsPerCustomer, ' 打数/人'));

    // 4. 単価 (客単価 & 一品単価)
    if (!hasBoth) {
      resetKpiValueClass('kpi-avg-spend');
      setTextWithPop('kpi-avg-spend', Fmt.yen(t.avgSpend));
    }
    setText('kpi-avg-price-sub', '一品単価: ' + Fmt.yen(t.avgItemPrice));

    // 5. 値引率 & 値引金額 (現状維持)
    setTextWithPop('kpi-discount-rate', Fmt.percent(t.discountRate));
    setText('kpi-discount-rate-sub', '値引額 ' + Fmt.yen(t.discount) +
      (peak.discountRate ? ' ／ 最大 ' + peak.discountRate.label + '（' + Fmt.percent(peak.discountRate.value) + '）' : ''));

    // 6. ピーク構成比連動 (現状維持)
    renderKpiPeakSplit(primary, compare);

    // 比較バッジおよび比較数値 (1〜5) は分析・比較の両方が存在する場合に表示
    if (hasBoth) {
      const c = compare.totals;

      // 分析データの現時間帯（最新実績スロット）を特定（棒グラフホバーの累計表示と同様）
      const { curSlot, cmpSlot } = getCutoffCumContext(primary, compare);

      // 分析データの現時間帯累計値
      const curCumSales = curSlot && Fmt.isNum(curSlot.cumSales) ? curSlot.cumSales : t.sales;
      const curCumCustomers = curSlot && Fmt.isNum(curSlot.cumCustomers) ? curSlot.cumCustomers : t.customers;
      const curCumItems = curSlot && Fmt.isNum(curSlot.cumItems) ? curSlot.cumItems : t.items;

      // 比較データの現時間帯累計値（ホバー累計表示対象と完全一致）
      const cmpCumSales = cmpSlot && Fmt.isNum(cmpSlot.cumSales) ? cmpSlot.cumSales : (!curSlot ? c.sales : null);
      const cmpCumCustomers = cmpSlot && Fmt.isNum(cmpSlot.cumCustomers) ? cmpSlot.cumCustomers : (!curSlot ? c.customers : null);
      const cmpCumItems = cmpSlot && Fmt.isNum(cmpSlot.cumItems) ? cmpSlot.cumItems : (!curSlot ? c.items : null);

      // 1〜4 (売上・客数・打数・単価): 対比を上部に大きく表示し、実績・比較値を下部に表示
      setKpiRatioValue('kpi-sales', curCumSales, cmpCumSales);
      setKpiRatioValue('kpi-customers', curCumCustomers, cmpCumCustomers);
      setKpiRatioValue('kpi-items', curCumItems, cmpCumItems);
      setKpiRatioValue('kpi-avg-spend', t.avgSpend, c.avgSpend);

      setActualAndCompareText(
        'kpi-sales-compare',
        Fmt.yen(t.sales),
        Fmt.isNum(curCumSales) && Fmt.isNum(cmpCumSales) ? curCumSales - cmpCumSales : null,
        (v) => Fmt.yen(v),
        Fmt.yen(cmpCumSales)
      );
      setActualAndCompareText(
        'kpi-customers-compare',
        Fmt.integer(t.customers, ' 人'),
        Fmt.isNum(curCumCustomers) && Fmt.isNum(cmpCumCustomers) ? curCumCustomers - cmpCumCustomers : null,
        (v) => Fmt.integer(v, ' 人'),
        Fmt.integer(cmpCumCustomers, ' 人')
      );
      setActualAndCompareText(
        'kpi-items-compare',
        Fmt.integer(t.items, ' 打数'),
        Fmt.isNum(curCumItems) && Fmt.isNum(cmpCumItems) ? curCumItems - cmpCumItems : null,
        (v) => Fmt.integer(v, ' 打数'),
        Fmt.integer(cmpCumItems, ' 打数')
      );
      setActualAndCompareText(
        'kpi-avg-spend-compare',
        '客単価: ' + Fmt.yen(t.avgSpend),
        Fmt.isNum(t.avgSpend) && Fmt.isNum(c.avgSpend) ? t.avgSpend - c.avgSpend : null,
        (v) => Fmt.yen(v),
        '客単価: ' + Fmt.yen(c.avgSpend) + ' ／ 一品: ' + Fmt.yen(c.avgItemPrice)
      );

      ['kpi-sales-badge', 'kpi-customers-badge', 'kpi-items-badge', 'kpi-price-badge']
        .forEach((id) => renderBadge(id, null, null));

      // 5. 値引率 (現状維持)
      const d = Fmt.pointDiff(t.discountRate, c.discountRate);
      renderBadge('kpi-discount-rate-badge', d, '比較差 ' + Fmt.pointText(d), 'down');
      setCompareText('kpi-discount-rate-compare', '値引率: ' + Fmt.percent(c.discountRate) + '（' + Fmt.yen(c.discount) + '）');
    } else {
      ['kpi-sales-badge', 'kpi-customers-badge', 'kpi-items-badge', 'kpi-price-badge', 'kpi-discount-rate-badge']
        .forEach((id) => renderBadge(id, null, null));
      ['kpi-sales-compare', 'kpi-customers-compare', 'kpi-items-compare', 'kpi-avg-spend-compare', 'kpi-discount-rate-compare']
        .forEach(hideCompareText);
    }

    // スパークライン（比較データのみの場合は破線のみ、両方ある場合は実線＋破線で描画）
    const pSeries = (key) => (primary ? primary.slots.map((s) => (s.hasData ? s[key] : null)) : null);
    const cSeries = (key) => (compare ? compare.slots.map((s) => (s.hasData ? s[key] : null)) : null);

    HourlyChart.renderSparkline(document.getElementById('spark-sales'), pSeries('sales'), 'sales', cSeries('sales'));
    HourlyChart.renderSparkline(document.getElementById('spark-customers'), pSeries('customers'), 'customers', cSeries('customers'));
    HourlyChart.renderSparkline(document.getElementById('spark-items'), pSeries('items'), 'items', cSeries('items'));
    HourlyChart.renderSparkline(document.getElementById('spark-discount-rate'), pSeries('discountRate'), 'discountRate', cSeries('discountRate'));

    // スパークラインのミニ凡例表示制御（分析・比較の両方が存在する場合のみ表示）
    ['spark-sales-legend', 'spark-customers-legend', 'spark-items-legend', 'spark-discount-rate-legend'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('hidden', !hasBoth);
    });
  }

  function renderKpiPeakSplit(primary, compare) {
    const baseDS = primary || compare;
    if (!baseDS) return;
    const isCompareOnly = !primary && Boolean(compare);
    const hasBoth = Boolean(primary && compare);
    const total = baseDS.totals.sales;
    const activeBands = state.timeBands.filter((b) => b.enabled);

    // タイトル更新: 有効な時間帯区分名に動的連動
    let titleText = '売上構成比';
    if (activeBands.length > 0 && activeBands.length <= 5) {
      titleText = activeBands.map((b) => b.name).join(' ／ ') + ' 売上構成比';
    } else if (activeBands.length > 5) {
      titleText = '時間帯別 売上構成比 (' + activeBands.length + '区分)';
    }
    if (isCompareOnly) titleText += '（比較）';
    setText('kpi-peak-split-title', titleText);

    const cardEl = document.querySelector('.kpi-card.peak-split');
    if (cardEl) {
      cardEl.dataset.bands = String(activeBands.length);
    }

    if (!Fmt.isNum(total) || total <= 0 || activeBands.length === 0) {
      setText('kpi-peak-split', '-');
      const emptySub = activeBands.length === 0
        ? '有効な時間帯区分がありません'
        : activeBands.map((b) => b.name + ' -').join(' ／ ');
      setText('kpi-peak-split-sub', emptySub);
      hideCompareText('kpi-peak-split-compare');
      renderBadge('kpi-peak-split-badge', null, null);
      HourlyChart.renderBandSparkline(document.getElementById('spark-peak-split'), []);
      return;
    }

    // 各有効区分の売上および構成比を算出
    const bandStats = activeBands.map((b) => {
      const sales = baseDS.slots
        .filter((s) => s.hasData && s.hour >= b.from && s.hour <= b.to)
        .reduce((acc, s) => acc + (s.sales ?? 0), 0);
      const share = total > 0 ? (sales / total) * 100 : 0;
      return { band: b, sales, share };
    });

    // 全有効区分の構成比と金額を表示（5区分の場合もすべて表示）
    const textVal = bandStats.map((st) => st.band.name + ' ' + st.share.toFixed(1) + '%').join(' ／ ');
    const subVal = bandStats.map((st) => st.band.name + ' ' + Fmt.yen(st.sales)).join(' ／ ');

    setTextWithPop('kpi-peak-split', textVal);
    setText('kpi-peak-split-sub', subVal);

    let cBandStats = null;
    if (hasBoth && compare.totals.sales > 0 && bandStats.length > 0) {
      const cTotal = compare.totals.sales;
      cBandStats = activeBands.map((b) => {
        const sales = compare.slots
          .filter((s) => s.hasData && s.hour >= b.from && s.hour <= b.to)
          .reduce((acc, s) => acc + (s.sales ?? 0), 0);
        const share = cTotal > 0 ? (sales / cTotal) * 100 : 0;
        return { band: b, sales, share };
      });
      const cTextVal = cBandStats.map((st) => st.band.name + ' ' + st.share.toFixed(1) + '%').join(' ／ ');
      setCompareText('kpi-peak-split-compare', cTextVal);

      // 最も売上構成比の高い主力区分で比率差を算出
      const primaryLead = [...bandStats].sort((a, b) => b.sales - a.sales)[0];
      const leadBand = primaryLead.band;
      const cLeadSales = compare.slots
        .filter((s) => s.hasData && s.hour >= leadBand.from && s.hour <= leadBand.to)
        .reduce((acc, s) => acc + (s.sales ?? 0), 0);
      const cLeadShare = (cLeadSales / cTotal) * 100;
      const diff = primaryLead.share - cLeadShare;
      renderBadge(
        'kpi-peak-split-badge',
        diff,
        leadBand.name + '比率差 ' + (diff >= 0 ? '+' : '') + diff.toFixed(1) + 'pt',
        'up'
      );
    } else {
      hideCompareText('kpi-peak-split-compare');
      renderBadge('kpi-peak-split-badge', null, null);
    }

    // 時間帯区分に色分けした横棒グラフ（スパークライン）を描画
    if (isCompareOnly) {
      HourlyChart.renderBandSparkline(document.getElementById('spark-peak-split'), [], bandStats);
    } else {
      HourlyChart.renderBandSparkline(document.getElementById('spark-peak-split'), bandStats, cBandStats);
    }
    const peakLegendEl = document.getElementById('spark-peak-split-legend');
    if (peakLegendEl) peakLegendEl.classList.toggle('hidden', !cBandStats);
  }

  function resetKpis() {
    if (dom['kpi-sales-label']) dom['kpi-sales-label'].textContent = '売上実績';
    if (dom['kpi-customers-label']) dom['kpi-customers-label'].textContent = '客数実績';
    if (dom['kpi-items-label']) dom['kpi-items-label'].textContent = '買上打数';
    ['kpi-sales', 'kpi-customers', 'kpi-items', 'kpi-avg-spend', 'kpi-discount-rate', 'kpi-peak-split'].forEach((id) => {
      resetKpiValueClass(id);
      setText(id, '-');
    });
    setText('kpi-sales-sub', 'ピーク: -');
    setText('kpi-customers-sub', 'ピーク: -');
    setText('kpi-items-sub', '買上打数: - 打数/人');
    setText('kpi-avg-price-sub', '一品単価: -');
    setText('kpi-discount-rate-sub', '値引額: - ／ 最大: -');
    setText('kpi-peak-split-title', '朝 ／ 昼 ／ 夜 売上構成比');
    setText('kpi-peak-split-sub', '朝 - ／ 昼 - ／ 夜 -');
    ['kpi-sales-badge', 'kpi-customers-badge', 'kpi-items-badge', 'kpi-price-badge', 'kpi-discount-rate-badge', 'kpi-peak-split-badge']
      .forEach((id) => renderBadge(id, null, null));
    ['kpi-sales-compare', 'kpi-customers-compare', 'kpi-items-compare', 'kpi-avg-spend-compare', 'kpi-discount-rate-compare', 'kpi-peak-split-compare']
      .forEach(hideCompareText);
    ['spark-sales-legend', 'spark-customers-legend', 'spark-items-legend', 'spark-discount-rate-legend', 'spark-peak-split-legend']
      .forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
      });
    HourlyChart.renderBandSparkline(document.getElementById('spark-peak-split'), []);
  }

  function renderShareBar(primary, compare) {
    dom['share-bar'].replaceChildren();
    if (dom['share-bar-compare']) dom['share-bar-compare'].replaceChildren();
    dom['share-legend'].replaceChildren();
    if (dom['share-meta-main']) dom['share-meta-main'].textContent = '';
    if (dom['share-meta-compare']) dom['share-meta-compare'].textContent = '';

    const mainBarContainer = dom['share-bar'] ? dom['share-bar'].parentElement : null;
    const hasPrimary = Boolean(primary && Fmt.isNum(primary.totals.sales) && primary.totals.sales > 0);
    const hasCompare = Boolean(compare && Fmt.isNum(compare.totals.sales) && compare.totals.sales > 0);

    if (mainBarContainer) mainBarContainer.classList.toggle('hidden', !hasPrimary);
    if (dom['share-bar-compare-container']) dom['share-bar-compare-container'].classList.toggle('hidden', !hasCompare);

    if (!hasPrimary && !hasCompare) return;

    const activeBands = state.timeBands.filter((b) => b.enabled);
    if (activeBands.length === 0) {
      const msg = document.createElement('div');
      msg.className = 'share-legend-item';
      msg.textContent = '※表示対象の時間帯区分が選択されていません。「時間帯区分を設定」から区分を有効にしてください。';
      dom['share-legend'].appendChild(msg);
      if (mainBarContainer) mainBarContainer.classList.add('hidden');
      if (dom['share-bar-compare-container']) dom['share-bar-compare-container'].classList.add('hidden');
      return;
    }

    let primaryBandData = null;
    if (hasPrimary) {
      const total = primary.totals.sales;
      if (dom['share-meta-main']) {
        dom['share-meta-main'].textContent =
          primary.meta.dateLabel + ' ' + primary.meta.storeName + ' （売上合計: ' + Fmt.yen(total) + '）';
      }

      primaryBandData = activeBands.map((band) => {
        const sales = primary.slots
          .filter((s) => s.hasData && s.hour >= band.from && s.hour <= band.to)
          .reduce((acc, s) => acc + (s.sales ?? 0), 0);
        const share = (sales / total) * 100;
        return { band, sales, share };
      });

      primaryBandData.forEach(({ band, sales, share }) => {
        const segment = document.createElement('div');
        segment.className = 'share-segment';
        segment.style.backgroundColor = band.color || '#38bdf8';
        segment.style.setProperty('--share', share.toFixed(2));
        segment.textContent = share >= 6 ? share.toFixed(1) + '%' : '';
        const rangeText = String(band.from).padStart(2, '0') + ':00〜' + String(band.to).padStart(2, '0') + ':00';
        segment.setAttribute('title', '【分析】' + band.name + ' (' + rangeText + '): ' + Fmt.yen(sales) + '（' + share.toFixed(1) + '%）');
        dom['share-bar'].appendChild(segment);
      });
    }

    let compareBandData = null;
    if (hasCompare) {
      const cTotal = compare.totals.sales;
      if (dom['share-meta-compare']) {
        dom['share-meta-compare'].textContent =
          compare.meta.dateLabel + ' ' + compare.meta.storeName + ' （売上合計: ' + Fmt.yen(cTotal) + '）';
      }

      compareBandData = activeBands.map((band) => {
        const sales = compare.slots
          .filter((s) => s.hasData && s.hour >= band.from && s.hour <= band.to)
          .reduce((acc, s) => acc + (s.sales ?? 0), 0);
        const share = cTotal > 0 ? (sales / cTotal) * 100 : 0;
        return { band, sales, share };
      });

      if (dom['share-bar-compare']) {
        compareBandData.forEach(({ band, sales, share }) => {
          const segment = document.createElement('div');
          segment.className = 'share-segment';
          segment.style.backgroundColor = band.color || '#38bdf8';
          segment.style.setProperty('--share', share.toFixed(2));
          segment.textContent = share >= 6 ? share.toFixed(1) + '%' : '';
          const rangeText = String(band.from).padStart(2, '0') + ':00〜' + String(band.to).padStart(2, '0') + ':00';
          segment.setAttribute('title', '【比較】' + band.name + ' (' + rangeText + '): ' + Fmt.yen(sales) + '（' + share.toFixed(1) + '%）');
          dom['share-bar-compare'].appendChild(segment);
        });
      }
    }

    // 凡例生成（両方ある場合は分析 vs 比較の構成比と比率差、片方のみの場合は存在する側を表示）
    const baseBandData = primaryBandData || compareBandData || [];
    baseBandData.forEach((bData, idx) => {
      const band = bData.band;
      const rangeText = String(band.from).padStart(2, '0') + ':00〜' + String(band.to).padStart(2, '0') + ':00';
      const legend = document.createElement('span');
      legend.className = 'share-legend-item';

      const swatch = document.createElement('span');
      swatch.className = 'share-swatch';
      swatch.style.backgroundColor = band.color || '#38bdf8';

      const label = document.createElement('span');
      label.className = 'share-legend-label';
      label.textContent = band.name + ' (' + rangeText + '): ';

      const valMain = document.createElement('strong');
      valMain.className = 'share-legend-val';
      valMain.textContent = Fmt.yen(bData.sales) + '（' + bData.share.toFixed(1) + '%）';

      legend.append(swatch, label, valMain);

      if (hasPrimary && hasCompare && compareBandData && compareBandData[idx]) {
        const cData = compareBandData[idx];
        const diffPt = bData.share - cData.share;
        const diffSpan = document.createElement('span');
        diffSpan.className = 'share-legend-diff';
        diffSpan.style.marginLeft = '6px';
        diffSpan.style.fontSize = '12px';
        diffSpan.style.color = 'var(--text-muted, #64748b)';

        const diffSign = diffPt > 0 ? '+' : '';
        const diffColor = Math.abs(diffPt) < 0.05 ? 'inherit' : (diffPt > 0 ? '#10b981' : '#ef4444');
        diffSpan.textContent = ' [比較: ' + Fmt.yen(cData.sales) + ' (' + cData.share.toFixed(1) + '%) / 差: ';

        const diffVal = document.createElement('span');
        diffVal.style.color = diffColor;
        diffVal.style.fontWeight = '600';
        diffVal.textContent = diffSign + diffPt.toFixed(1) + 'pt';

        const closeParen = document.createTextNode(']');
        diffSpan.append(diffVal, closeParen);
        legend.appendChild(diffSpan);
      }

      dom['share-legend'].appendChild(legend);
    });
  }

  // ---------------------------------------------------------------------------
  // テーブル
  // ---------------------------------------------------------------------------

  function setTableView(view) {
    if (state.tableView === view) return;
    state.tableView = view;
    if (dom['btn-table-view-primary']) {
      dom['btn-table-view-primary'].classList.toggle('active', view === 'primary');
    }
    if (dom['btn-table-view-compare']) {
      dom['btn-table-view-compare'].classList.toggle('active', view === 'compare');
    }
    if (dom['table-main-title']) {
      dom['table-main-title'].textContent = view === 'compare' ? '時間帯別 実績一覧（比較データ）' : '時間帯別 実績一覧（分析データ）';
    }
    renderTableHeader();
    renderTable();
  }

  function getEffectiveTableView() {
    if (!state.primary && state.compare) return 'compare';
    if (state.primary && !state.compare) return 'primary';
    return state.tableView === 'compare' ? 'compare' : 'primary';
  }

  function activeColumns() {
    if (!state.compare || !state.primary) return TABLE_COLUMNS;
    return getEffectiveTableView() === 'compare'
      ? TABLE_COLUMNS.concat(PRIMARY_COMPARE_COLUMNS)
      : TABLE_COLUMNS.concat(COMPARE_COLUMNS);
  }

  function renderTableHeader() {
    const headerRow = dom['table-header-row'];
    if (!headerRow) return;
    headerRow.replaceChildren();
    let previousGroup = 'hour';

    activeColumns().forEach((col) => {
      const group = col.group || 'cmp';
      const th = document.createElement('th');
      th.scope = 'col';
      if (group !== previousGroup) th.className = group === 'cum' ? 'th-group-cum' : 'th-group-cmp';
      previousGroup = group;

      const isActive = state.sort.key === col.key;
      th.setAttribute('aria-sort', isActive ? (state.sort.direction === 'asc' ? 'ascending' : 'descending') : 'none');

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'th-sort-btn' + (col.key === 'hour' ? ' align-center' : '');
      button.setAttribute('aria-sort-active', String(isActive));
      button.textContent = col.label;
      const indicator = document.createElement('span');
      indicator.className = 'sort-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      indicator.textContent = isActive ? (state.sort.direction === 'asc' ? '▲' : '▼') : '⇅';
      button.appendChild(indicator);
      button.addEventListener('click', () => changeSort(col.key));
      th.appendChild(button);
      headerRow.appendChild(th);
    });
  }

  function changeSort(key) {
    if (!state.primary && !state.compare) return;
    if (state.sort.key === key) {
      state.sort.direction = state.sort.direction === 'asc' ? 'desc' : 'asc';
    } else {
      state.sort = { key, direction: key === 'hour' ? 'asc' : 'desc' };
    }
    renderTableHeader();
    renderTable();
    persistCurrentState();
  }

  function compareValue(slot, col, otherSlot) {
    if (!col.source) return slot[col.key];
    if (!otherSlot || !otherSlot.hasData || !slot.hasData) return null;
    return col.mode === 'ratio'
      ? Fmt.ratio(slot[col.source], otherSlot[col.source])
      : Fmt.pointDiff(slot[col.source], otherSlot[col.source]);
  }

  function sortedSlotIndexes() {
    const isCompareView = getEffectiveTableView() === 'compare';
    const currentDS = isCompareView ? state.compare : state.primary;
    const otherDS = isCompareView ? state.primary : state.compare;
    if (!currentDS || !Array.isArray(currentDS.slots)) return [];
    const col = activeColumns().find((c) => c.key === state.sort.key) || TABLE_COLUMNS[0];
    const indexes = currentDS.slots.map((_, i) => i);
    if (col.key === 'hour') {
      return state.sort.direction === 'asc' ? indexes : indexes.reverse();
    }
    const otherSlotOf = (slot) => (otherDS && Array.isArray(otherDS.slots) ? otherDS.slots.find((s) => s.hour === slot.hour) : null);
    const valueOf = (i) => compareValue(currentDS.slots[i], col, otherSlotOf(currentDS.slots[i]));
    const factor = state.sort.direction === 'asc' ? 1 : -1;
    return indexes.sort((a, b) => {
      const va = valueOf(a);
      const vb = valueOf(b);
      if (!Fmt.isNum(va) && !Fmt.isNum(vb)) return a - b;
      if (!Fmt.isNum(va)) return 1;
      if (!Fmt.isNum(vb)) return -1;
      return (va - vb) * factor || a - b;
    });
  }

  function columnMax(slots, key) {
    return slots.reduce((max, s) => (s.hasData && Fmt.isNum(s[key]) && s[key] > max ? s[key] : max), 0);
  }

  function createCell(text, classNames) {
    const td = document.createElement('td');
    if (classNames) td.className = classNames;
    td.textContent = text;
    return td;
  }

  function cmpCell(value, col) {
    const text = col.mode === 'ratio' ? Fmt.ratioText(value) : Fmt.pointText(value);
    let tone = 'text-diff-neutral';
    if (Fmt.isNum(value)) {
      const delta = col.mode === 'ratio' ? value - 100 : value;
      const isGood = col.mode === 'ratio' ? delta > 0 : delta < 0;
      if (delta !== 0) tone = isGood ? 'text-diff-up' : 'text-diff-down';
    }
    return createCell(text, 'text-right ' + tone);
  }

  function renderTable() {
    const primary = state.primary;
    const compare = state.compare;
    if (!primary && !compare) return;
    const isCompareView = getEffectiveTableView() === 'compare';
    const currentDS = isCompareView ? compare : primary;
    const otherDS = isCompareView ? primary : compare;
    if (!currentDS || !Array.isArray(currentDS.slots)) return;
    const cmpCols = isCompareView ? PRIMARY_COMPARE_COLUMNS : COMPARE_COLUMNS;

    const body = dom['table-body'];
    if (!body) return;
    body.replaceChildren();
    rowByIndex.clear();

    const maxima = Object.create(null);
    TABLE_COLUMNS.forEach((col) => { if (col.heat) maxima[col.key] = columnMax(currentDS.slots, col.key); });
    const peakSalesIndex = currentDS.totals.peak.sales ? currentDS.totals.peak.sales.index : null;

    sortedSlotIndexes().forEach((index) => {
      const slot = currentDS.slots[index];
      const otherSlot = (otherDS && Array.isArray(otherDS.slots)) ? otherDS.slots.find((s) => s.hour === slot.hour) : null;
      const tr = document.createElement('tr');
      tr.dataset.index = String(index);
      tr.tabIndex = 0;
      if (!slot.hasData) tr.classList.add('row-empty');

      const timeCell = createCell(slot.label, 'td-time');
      if (index === peakSalesIndex) {
        const mark = document.createElement('span');
        mark.className = 'peak-mark';
        mark.textContent = 'PEAK';
        mark.setAttribute('title', (isCompareView ? '比較' : '分析') + '売上ピーク時間帯');
        timeCell.appendChild(mark);
      }
      tr.appendChild(timeCell);

      TABLE_COLUMNS.slice(1).forEach((col) => {
        const value = slot.hasData ? slot[col.key] : null;
        const classes = ['text-right'];
        if (col.group === 'cum') classes.push('td-cum');
        if (col.key === 'cumSales') classes.push('td-cum-first');
        const td = createCell(col.format(value), classes.join(' '));
        if (col.heat && Fmt.isNum(value) && maxima[col.key] > 0) {
          td.classList.add('heat', 'heat-' + col.heat);
          td.style.setProperty('--heat', Math.max(0, value / maxima[col.key]).toFixed(3));
        }
        tr.appendChild(td);
      });

      if (otherDS) {
        cmpCols.forEach((col, i) => {
          const td = cmpCell(compareValue(slot, col, otherSlot), col);
          if (i === 0) td.classList.add('td-cum-first');
          tr.appendChild(td);
        });
      }

      tr.addEventListener('mouseenter', () => onRowHover(index));
      tr.addEventListener('focus', () => onRowHover(index));
      tr.addEventListener('mouseleave', () => onRowHover(null));
      tr.addEventListener('blur', () => onRowHover(null));
      rowByIndex.set(index, tr);
      body.appendChild(tr);
    });

    renderTableFooter(currentDS, otherDS, cmpCols);
  }

  function renderTableFooter(currentDS, otherDS, cmpCols) {
    const foot = dom['table-foot'];
    if (!foot) return;
    foot.replaceChildren();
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

    const tr = document.createElement('tr');
    tr.appendChild(createCell(state.aggMode === 'avg' ? '平均' : '合計', 'td-time'));
    TABLE_COLUMNS.slice(1).forEach((col) => {
      const classes = ['text-right'];
      if (col.group === 'cum') classes.push('td-cum');
      if (col.key === 'cumSales') classes.push('td-cum-first');
      tr.appendChild(createCell(col.format(totalsByKey[col.key]), classes.join(' ')));
    });
    if (otherDS && cmpCols) {
      const c = otherDS.totals;

      // 現時間帯（currentDSの最新実績スロット）の特定
      const { curSlot, cmpSlot: othSlot } = getCutoffCumContext(currentDS, otherDS);

      const cumKeyMap = {
        sales: 'cumSales',
        customers: 'cumCustomers',
        items: 'cumItems',
        discountRate: 'cumDiscountRate'
      };

      cmpCols.forEach((col, i) => {
        let value = null;
        const cumKey = cumKeyMap[col.source];

        // 右側3列（売上、客数、打数）の合計値は、全体比ではなく現時点の時間帯累計比（ホバー累計値と同一）を算出
        if (col.mode === 'ratio' && cumKey && curSlot && othSlot && Fmt.isNum(curSlot[cumKey]) && Fmt.isNum(othSlot[cumKey])) {
          value = Fmt.ratio(curSlot[cumKey], othSlot[cumKey]);
        } else if (col.mode === 'point' && cumKey && curSlot && othSlot && Fmt.isNum(curSlot[cumKey]) && Fmt.isNum(othSlot[cumKey])) {
          value = Fmt.pointDiff(curSlot[cumKey], othSlot[cumKey]);
        } else {
          // フォールバック: 全体合計の対比
          value = col.mode === 'ratio' ? Fmt.ratio(t[col.source], c[col.source]) : Fmt.pointDiff(t[col.source], c[col.source]);
        }

        const td = cmpCell(value, col);
        if (i === 0) td.classList.add('td-cum-first');
        tr.appendChild(td);
      });
    }
    foot.appendChild(tr);
  }

  function renderEmptyTable() {
    if (!dom['table-body']) return;
    dom['table-body'].replaceChildren();
    if (dom['table-foot']) dom['table-foot'].replaceChildren();
    rowByIndex.clear();
    const tr = document.createElement('tr');
    const td = createCell('CSVまたはExcelを読み込むと 08:00〜23:00 の時間帯別データを表示します', 'table-empty-cell');
    td.colSpan = activeColumns().length;
    tr.appendChild(td);
    dom['table-body'].appendChild(tr);
  }

  function onRowHover(index) {
    setActiveRow(index);
    HourlyChart.highlightIndex(index);
  }

  function setActiveRow(index) {
    if (state.activeRowIndex !== null && rowByIndex.has(state.activeRowIndex)) {
      rowByIndex.get(state.activeRowIndex).classList.remove('row-active');
    }
    state.activeRowIndex = index;
    if (index !== null && rowByIndex.has(index)) {
      rowByIndex.get(index).classList.add('row-active');
    }
  }

  // ---------------------------------------------------------------------------
  // 操作系
  // ---------------------------------------------------------------------------

  function toggleMetric(chip) {
    const key = chip.dataset.metric;
    const series = chip.dataset.series;
    const visibilityKey = (key === 'sales' && series === 'compare') ? 'salesCompare' : key;
    if (!Object.prototype.hasOwnProperty.call(state.visibility, visibilityKey)) return;
    state.visibility[visibilityKey] = !state.visibility[visibilityKey];
    chip.setAttribute('aria-pressed', String(state.visibility[visibilityKey]));
    HourlyChart.setMetricVisibility(key, state.visibility[visibilityKey], series);
    persistCurrentState();
  }

  function toggleTable() {
    const container = dom['table-container'];
    const willShow = container.classList.contains('hidden');
    container.classList.toggle('hidden', !willShow);
    dom['btn-toggle-table'].textContent = willShow ? 'データ一覧を隠す ▲' : 'データ一覧を表示 ▼';
    dom['btn-toggle-table'].setAttribute('aria-expanded', String(willShow));
  }

  function sanitizeFileNamePart(text) {
    return String(text || '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/…$/, '')
      .slice(0, 40);
  }

  async function exportPng() {
    if (state.isExportingPng) return;
    const baseDS = state.primary || state.compare;
    if (!baseDS) return;
    const Exporter = global.HourlyExporter;
    if (!Exporter || typeof Exporter.exportA4ReportPages !== 'function') {
      showStatus('PNG出力モジュールが読み込まれていません。', 'error');
      return;
    }

    const meta = baseDS.meta;
    const modeTag = state.aggMode === 'avg' ? '_平均' : '_合算';
    const prefixTag = (!state.primary && state.compare) ? '時間帯別売上_比較_' : '時間帯別売上_';
    const baseFileName = (prefixTag + sanitizeFileNamePart(meta.isoDate || '日付不明') + '_' + sanitizeFileNamePart(meta.storeName) + modeTag)
      .slice(0, MAX_EXPORT_NAME_LENGTH - 16);

    const effView = getEffectiveTableView();
    const tableCurrentDS = effView === 'compare' ? state.compare : state.primary;
    const tableOtherDS = effView === 'compare' ? state.primary : state.compare;

    state.isExportingPng = true;
    if (dom['btn-export-png']) dom['btn-export-png'].disabled = true;

    try {
      const result = await Exporter.exportA4ReportPages({
        baseFileName,
        currentProfile: state.currentProfile,
        aggMode: state.aggMode,
        primary: state.primary,
        compare: state.compare,
        visibility: Object.assign({}, state.visibility),
        timeBands: state.timeBands,
        tableView: effView,
        sort: Object.assign({}, state.sort),
        cutoffContext: getCutoffCumContext(state.primary, state.compare),
        tableColumns: activeColumns(),
        sortedIndexes: sortedSlotIndexes(),
        tableCutoffContext: tableCurrentDS && tableOtherDS
          ? getCutoffCumContext(tableCurrentDS, tableOtherDS)
          : { curSlot: null, cmpSlot: null }
      });
      showStatus(
        'A4印刷用PNG 2枚を保存しました: ' + result.chartFileName + ' ／ ' + result.tableFileName,
        'success'
      );
    } catch (error) {
      console.error('[HourlySales] export failed', error);
      showStatus('PNG保存に失敗しました。', 'error');
    } finally {
      state.isExportingPng = false;
      if (dom['btn-export-png']) {
        dom['btn-export-png'].disabled = !(state.primary || state.compare);
      }
    }
  }

  async function resetAllData() {
    state.rawMainFiles = [];
    state.rawCompareFiles = [];
    state.primary = null;
    state.compare = null;
    state.loadSequence.main++;
    state.loadSequence.compare++;
    state.sort = { key: 'hour', direction: 'asc' };
    state.activeRowIndex = null;
    state.timeBands = JSON.parse(JSON.stringify(DEFAULT_TIME_BANDS));
    updateFilePill('main', null);
    updateFilePill('compare', null);
    renderBandSettingsList();
    updateDashboard();

    if (HourlyStorage) {
      await HourlyStorage.clearState(state.currentProfile);
    }
    showStatus('「' + state.currentProfile + '」の読み込みデータと保存データをリセットしました。', 'info');
  }

  function showStatus(message, type, autoHideMs) {
    const banner = dom['status-message'];
    if (!banner) return;
    const allowed = ['info', 'success', 'error', 'warning'];
    const tone = allowed.includes(type) ? type : 'info';
    banner.textContent = message;
    banner.className = 'status-banner status-' + tone;
    if (state.statusTimerId !== null) {
      clearTimeout(state.statusTimerId);
      state.statusTimerId = null;
    }
    const delay = autoHideMs === undefined ? STATUS_AUTO_HIDE_MS : autoHideMs;
    if (delay > 0) {
      state.statusTimerId = setTimeout(() => {
        banner.classList.add('hidden');
        state.statusTimerId = null;
      }, delay);
    }
  }

  // ---------------------------------------------------------------------------
  // 全画面 / テーマ
  // ---------------------------------------------------------------------------

  function initFullscreen() {
    const button = dom['btn-fullscreen'];
    if (!button) return;
    if (!document.fullscreenEnabled) {
      button.disabled = true;
      button.title = 'このブラウザは全画面表示に対応していません';
      return;
    }
    button.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        } else {
          await document.documentElement.requestFullscreen();
        }
      } catch (error) {
        console.error('[HourlySales] fullscreen failed', error);
        showStatus('全画面表示を切り替えられませんでした。', 'error');
      }
    });
    document.addEventListener('fullscreenchange', () => {
      const isFull = Boolean(document.fullscreenElement);
      button.setAttribute('aria-pressed', String(isFull));
      const label = isFull ? '全画面表示を終了' : '全画面表示に切り替え';
      button.setAttribute('aria-label', label);
      button.title = label + 'ます';
    });
  }

  function readStoredTheme() {
    try {
      const stored = global.localStorage.getItem(THEME_STORAGE_KEY);
      return ALLOWED_THEMES.includes(stored) ? stored : 'dark';
    } catch (error) {
      return 'dark';
    }
  }

  function initTheme() {
    applyTheme(readStoredTheme(), false);
  }

  function toggleTheme() {
    const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    try {
      global.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch (error) { }
    applyTheme(next, true);
  }

  function applyTheme(theme, shouldRerender) {
    const safeTheme = ALLOWED_THEMES.includes(theme) ? theme : 'dark';
    document.documentElement.setAttribute('data-theme', safeTheme);
    const button = dom['btn-theme-toggle'];
    if (!button) return;
    const isLight = safeTheme === 'light';
    const label = isLight ? 'ダークモードに切り替え' : 'ライトモードに切り替え';
    button.setAttribute('aria-pressed', String(isLight));
    button.setAttribute('aria-label', label);
    button.title = label + 'ます';
    if (shouldRerender) {
      if (state.currentViewMode === 'kanban') {
        renderKanbanView();
      } else if (state.primary || state.compare) {
        updateDashboard();
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})(window);
