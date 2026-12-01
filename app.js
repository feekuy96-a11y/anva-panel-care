/* === Domain Model (exact parity with original worker/model.js & Apps Script Model.gs) === */
const roundCount = 7;
const roundStatuses = {waiting:'รอนัดหมาย', washed:'ล้างแล้ว', unspecified:'ไม่ระบุ', cancelled:'ยกเลิก'};
function roundStatus(round) {
  if (round.status) return round.status;
  if (round.done || round.completed) return 'washed';
  return round.due ? 'waiting' : 'unspecified';
}
function warrantyYears(months) {
  return months == null ? '' : Number((months / 12).toFixed(6));
}
function monthsFromYears(years) {
  if (years === '' || years == null) return null;
  const months = Number(years) * 12;
  const rounded = Math.round(months);
  if (!Number.isFinite(months) || Math.abs(months - rounded) > 0.00001)
    throw new Error('จำนวนปีที่รับประกันต้องเทียบได้กับจำนวนเดือนเต็ม เช่น 1.5 ปี');
  return rounded;
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === value;
}
function cleanJob(value) {
  if (!value || typeof value !== 'object') throw new Error('รูปแบบรายการไม่ถูกต้อง');
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const site = typeof value.site === 'string' ? value.site.trim() : '';
  if (!name || !site || name.length > 160 || site.length > 160)
    throw new Error('กรอกชื่อลูกค้าและหน้างานให้ครบ (ช่องละไม่เกิน 160 ตัวอักษร)');
  const date = (input) => {
    if (!input) return '';
    if (typeof input !== 'string' || !validDate(input)) throw new Error('วันที่ไม่ถูกต้อง');
    return input;
  };
  const notes = typeof value.notes === 'string' ? value.notes.trim() : '';
  if (notes.length > 1000) throw new Error('หมายเหตุต้องไม่เกิน 1,000 ตัวอักษร');
  const start = date(value.start);
  let end = date(value.end);
  const warrantyMonths = value.warrantyMonths ?? null;
  if (warrantyMonths !== null && (!Number.isInteger(warrantyMonths) || warrantyMonths < 0 || warrantyMonths > 600))
    throw new Error('ระยะประกันต้องเป็นจำนวนเต็ม 0–600 เดือน');
  if (!Array.isArray(value.rounds) || value.rounds.length !== roundCount)
    throw new Error('รูปแบบรอบล้างไม่ถูกต้อง');
  let previous = '';
  const rounds = value.rounds.map((round, i) => {
    const due = date(round?.due), done = date(round?.done);
    if (due && previous && due < previous) throw new Error('กำหนดล้างครั้งที่ ' + (i + 1) + ' ต้องอยู่หลังหรือวันเดียวกับรอบก่อนหน้า');
    if (due) previous = due;
    const status = round?.status || '';
    if (status && !Object.hasOwn(roundStatuses,status)) throw new Error('สถานะรอบล้างไม่ถูกต้อง');
    if (done && status && status !== 'washed') throw new Error('เลือกสถานะล้างแล้วสำหรับรอบที่ระบุวันที่ล้างจริง');
    const completed = status ? status === 'washed' : Boolean(done) || round?.completed === true;
    if (done && !due) throw new Error('กรอกกำหนดล้างก่อนบันทึกวันที่ล้างจริงครั้งที่ ' + (i + 1));
    return {due, done, completed, status};
  });
  if (!end && start && warrantyMonths !== null && warrantyMonths > 0) {
    end = dateAfterMonths(start, warrantyMonths);
  }
  return {name, site, start, end, warrantyMonths, rounds, notes, scheduleReviewed:true};
}
function dateAfterMonths(start, months) {
  const date = new Date(start + 'T00:00:00Z');
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const endOfMonth = new Date(date);
  endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, endOfMonth.getUTCDate()));
  return date.toISOString().slice(0, 10);
}
function warrantyRoundOffsets(months) {
  if (!Number.isInteger(months) || months < 1 || months > 600) return [];
  const interval = months <= 12 ? 6 : 12;
  const count = Math.min(roundCount, Math.ceil(months / interval));
  return Array.from({length:count}, (_,i) => Math.min(months, (i+1)*interval));
}
function suggestedDueDates(start, months) {
  if (!validDate(start)) return [];
  return warrantyRoundOffsets(months).map(offset => dateAfterMonths(start, offset)).filter(validDate);
}
function suggestEmptySchedule(job) {
  if (job.rounds.some(round => round.due || round.done || round.completed || round.status)) return job;
  const dates = suggestedDueDates(job.start, job.warrantyMonths);
  if (!dates.length) return job;
  return {...job, rounds:job.rounds.map((round,i) => ({...round,due:dates[i] || ''}))};
}

/* === ANVA Panel Care Web Client (GitHub Pages -> Google Apps Script API) === */
const $ = id => document.getElementById(id);
const labels = {future:'ยังไม่ถึงกำหนด', soon:'ใกล้ถึงกำหนด', late:'เลยกำหนด', done:'ล้างเสร็จแล้ว', unset:'ยังจัดตารางไม่ครบ'};
let pageSize = 100;
let soonMonths = 3;
const minSlots = 100;
const collator = new Intl.Collator('th');
const shortDate = new Intl.DateTimeFormat('th-TH', {day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const longDate = new Intl.DateTimeFormat('th-TH', {day:'numeric',month:'long',year:'numeric',timeZone:'Asia/Bangkok'});
const bangkokDate = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'});
let jobsOnFile = [], currentPage = 1, available = false, editing = null;
let today = '';
let lastMutation = 0;
let activeAuditFilter = null;
let lastAuditReport = null;

function getApiUrl() {
  const cfg = window.ANVA_CONFIG || {};
  const url = typeof cfg.API_URL === 'string' ? cfg.API_URL.trim() : '';
  if (!url || url.includes('REPLACE_WITH_YOUR_DEPLOYMENT_ID')) return '';
  return url;
}

function getActorLabel() {
  const cfg = window.ANVA_CONFIG || {};
  return (typeof cfg.ACTOR_LABEL === 'string' && cfg.ACTOR_LABEL.trim()) || 'owner';
}

/**
 * Sends CORS-preflight-free JSON POST requests to Google Apps Script Web App (/exec).
 * Uses Content-Type: text/plain;charset=utf-8, credentials: 'omit', redirect: 'follow'.
 */
async function callBackend(action, data = {}) {
  const apiUrl = getApiUrl();
  if (!apiUrl) {
    throw new Error('ยังไม่ได้ตั้งค่า Apps Script Web App URL ในไฟล์ config.js (ช่อง API_URL)');
  }
  const payload = {
    action,
    data,
    actor: getActorLabel(),
    origin: location.origin && location.origin !== 'null' ? location.origin : ''
  };

  let response;
  try {
    response = await fetch(apiUrl, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      credentials: 'omit',
      redirect: 'follow',
      body: JSON.stringify(payload)
    });
  } catch {
    throw new Error('เชื่อมต่อ Apps Script ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ตหรือ URL ใน config.js แล้วลองใหม่');
  }

  const result = await response.json().catch(() => null);
  if (result === null) {
    throw new Error('อ่านคำตอบจาก Apps Script ไม่ได้ กรุณาตรวจสอบสิทธิ์ Web App (Who has access: Anyone)');
  }

  if (result.ok !== true) {
    const error = new Error(result.error || 'โหลดข้อมูลไม่สำเร็จ กรุณาลองใหม่');
    error.status = result.status || response.status || 500;
    throw error;
  }
  return result.data;
}

function updateToday() {
  const now = new Date();
  const parts = Object.fromEntries(bangkokDate.formatToParts(now).map(({type,value}) => [type,value]));
  const year = parts.year;
  today = [year,parts.month,parts.day].join('-');
  if ($('today')) $('today').textContent = longDate.format(now);
}
function formatDate(date) { return date ? shortDate.format(new Date(date + 'T00:00:00Z')) : '—'; }
function icon(id) { return '<svg aria-hidden="true"><use href="#' + id + '"/></svg>'; }
function escapeText(value) {
  return String(value).replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[character]);
}
function isComplete(round) { return roundStatus(round) === 'washed'; }
function upcoming(job) {
  const required = warrantyRoundOffsets(job.warrantyMonths).length;
  if (required > 0 && job.rounds.filter(isComplete).length >= required) return {status:'done'};
  const index = job.rounds.findIndex(round => round.due && roundStatus(round) === 'waiting');
  if (index < 0) return {status:'unset'};
  const due = job.rounds[index].due;
  const reminderEnd = dateAfterMonths(today, soonMonths);
  return {index, due, status:due < today ? 'late' : due <= reminderEnd ? 'soon' : 'future'};
}
const statusIcons = {future:'calendar', soon:'clock', late:'alert', done:'check', unset:'list'};
function badge(status) {
  return '<span class="badge ' + status + '">' + icon(statusIcons[status] || 'list') + labels[status] + '</span>';
}
function sortedJobs() {
  return [...jobsOnFile].sort((a,b) => (a.rounds[0].due || '9999-12-31').localeCompare(b.rounds[0].due || '9999-12-31')
    || collator.compare(a.name,b.name) || collator.compare(a.site,b.site) || a.id.localeCompare(b.id));
}
function jobActions(job) {
  const id = escapeText(job.id), name = escapeText(job.name);
  return '<div class="job-actions">' +
    '<button type="button" data-view="' + id + '" class="icon-button action-btn view-button" title="ดูรายละเอียด" aria-label="ดูรายละเอียด ' + name + '">' + icon('eye') + '</button>' +
    '<button type="button" data-edit="' + id + '" class="icon-button action-btn edit-button" title="แก้ไข" aria-label="แก้ไข ' + name + '">' + icon('edit') + '</button>' +
    '<button type="button" data-delete="' + id + '" class="icon-button action-btn delete-button" title="ลบ" aria-label="ลบ ' + name + '">' + icon('trash') + '</button>' +
    '</div>';
}
function roundStatusText(status) {
  return status === 'unspecified' ? '-' : roundStatuses[status];
}
function renderRound(round) {
  const status = roundStatus(round);
  if (status === 'unspecified' && !round.due) return '-';
  const label = roundStatusText(status);
  return '<span class="round-date">' + formatDate(round.due) + '</span><span class="round-status ' +
    status + '">' + label + '</span>';
}
function renderRoundDots(rounds) {
  return '<span class="mobile-round-dots" aria-hidden="true">' + rounds.map((round, i) => {
    const st = roundStatus(round);
    return '<span class="tl-dot ' + st + '" title="ครั้งที่ ' + (i + 1) + ': ' + roundStatusText(st) + '">' + (i + 1) + '</span>';
  }).join('') + '</span>';
}
function renderRoundTimeline(rounds, includeDone) {
  return '<ol class="round-timeline">' + rounds.map((round, i) => {
    const st = roundStatus(round);
    const label = roundStatusText(st);
    const dueTxt = formatDate(round.due);
    const doneTxt = includeDone && round.done ? ' · ล้างจริง ' + formatDate(round.done) : '';
    return '<li class="tl-item ' + st + '">' +
      '<span class="tl-node ' + st + '">' + (i + 1) + '</span>' +
      '<div class="tl-content">' +
        '<div class="tl-top"><strong>ครั้งที่ ' + (i + 1) + '</strong><span class="round-status ' + st + '">' + label + '</span></div>' +
        '<small class="tl-date">' + (dueTxt === '—' ? 'ยังไม่กำหนดวันนัด' : 'นัด ' + dueTxt) + doneTxt + '</small>' +
      '</div></li>';
  }).join('') + '</ol>';
}
function renderDetailRoundTimeline(rounds) {
  return '<ol class="round-timeline detail-round-list">' + rounds.map((round, i) => {
    const r = i + 1;
    const st = roundStatus(round);
    const label = roundStatusText(st);
    const dueTxt = formatDate(round.due);
    const doneTxt = formatDate(round.done);
    return '<li class="tl-item detail-round-card ' + st + '" data-round="' + r + '">' +
      '<span class="tl-node ' + st + '">' + r + '</span>' +
      '<div class="tl-content">' +
        '<div class="tl-top"><strong>ครั้งที่ ' + r + '</strong><span class="round-status ' + st + '">' + label + '</span></div>' +
        '<div class="tl-dates-grid">' +
          '<div class="tl-date-box"><small>วันนัดล้าง</small><span>' + (dueTxt === '—' ? 'ยังไม่กำหนด' : dueTxt) + '</span></div>' +
          '<div class="tl-date-box"><small>วันที่ล้างจริง</small><span>' + doneTxt + '</span></div>' +
        '</div>' +
        '<div class="detail-round-photos" id="detail-round-photos-' + r + '" hidden></div>' +
      '</div></li>';
  }).join('') + '</ol>';
}
function formatWarranty(job) {
  const years = warrantyYears(job.warrantyMonths);
  return years === '' ? '—' : years.toLocaleString('th-TH',{maximumFractionDigits:2}) + ' ปี';
}
let dashboardMode = false;
function syncDashboardFiltersFromTable() {
  if ($('dash-filter-status')) $('dash-filter-status').value = $('filter').value;
  if ($('dash-filter-warranty')) $('dash-filter-warranty').value = $('filter-warranty').value;
  if ($('dash-filter-year')) {
    $('dash-filter-year').innerHTML = $('filter-year').innerHTML;
    $('dash-filter-year').value = $('filter-year').value;
  }
  if ($('dash-filter-month')) $('dash-filter-month').value = $('filter-month').value;
}
function syncTableFiltersFromDashboard() {
  $('filter').value = $('dash-filter-status').value;
  $('filter-warranty').value = $('dash-filter-warranty').value;
  $('filter-year').value = $('dash-filter-year').value;
  $('filter-month').value = $('dash-filter-month').value;
  currentPage = 1;
}

function renderAnalyticsDashboard(indexedJobs) {
  const page = $('analytics-page');
  const panel = $('analytics-panel');
  const tablePanel = $('table-panel');
  if (!page || !panel || !tablePanel) return;
  page.hidden = !dashboardMode;
  tablePanel.hidden = dashboardMode;
  const toggleBtn = $('open-dashboard-btn');
  if (toggleBtn) {
    toggleBtn.innerHTML = dashboardMode
      ? icon('list') + ' กลับหน้าตาราง'
      : icon('list') + ' ดูแดชบอร์ด';
  }
  if (!dashboardMode) return;
  syncDashboardFiltersFromTable();
  const filtered = filterJobs(indexedJobs, $('filter').value, $('query').value.trim().toLowerCase());
  $('analytics-scope-desc').textContent = 'กำลังแสดงข้อมูล ' + filtered.length + ' รายการ จากทั้งหมด ' + indexedJobs.length + ' รายการ';
  const sourceSet = filtered;

  const total = sourceSet.length;
  const statusList = [
    { key: 'future', label: labels.future, color: '#0284c7' },
    { key: 'soon', label: labels.soon, color: '#f59e0b' },
    { key: 'late', label: labels.late, color: '#e11d48' },
    { key: 'done', label: labels.done, color: '#059669' },
    { key: 'unset', label: labels.unset, color: '#64748b' }
  ];
  const statusRows = statusList.map(s => {
    const count = sourceSet.filter(x => x.status === s.key).length;
    const pct = total ? Math.round((count / total) * 100) : 0;
    return '<div class="dash-bar-row"><span>' + s.label + '</span><div class="dash-bar-track"><div class="dash-bar-fill" style="width:' + pct + '%;background:' + s.color + '"></div></div><strong>' + count + ' (' + pct + '%)</strong></div>';
  }).join('');

  // Dimension 2: Scheduled due dates by month (1..12)
  const monthNamesShort = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
  const monthCounts = Array(12).fill(0);
  let totalWashed = 0, totalWaiting = 0, totalCancelled = 0;
  const warrantyGroups = { '12': 0, '24': 0, '36+': 0, 'none': 0 };

  for (const { job } of sourceSet) {
    if (job.warrantyMonths === 12) warrantyGroups['12']++;
    else if (job.warrantyMonths === 24) warrantyGroups['24']++;
    else if (job.warrantyMonths != null && job.warrantyMonths >= 36) warrantyGroups['36+']++;
    else warrantyGroups['none']++;

    for (const r of (job.rounds || [])) {
      const st = roundStatus(r);
      if (st === 'washed') totalWashed++;
      else if (st === 'waiting') totalWaiting++;
      else if (st === 'cancelled') totalCancelled++;
      if (r.due && r.due.length >= 7) {
        const m = Number(r.due.slice(5, 7)) - 1;
        if (m >= 0 && m < 12) monthCounts[m]++;
      }
    }
  }
  const maxMonth = Math.max(1, ...monthCounts);
  const monthCols = monthCounts.map((c, idx) => {
    const h = Math.max(6, Math.round((c / maxMonth) * 72));
    return '<div class="dash-month-col" title="' + monthNamesShort[idx] + ': ' + c + ' รอบ"><span class="dash-month-val">' + (c || '') + '</span><div class="dash-month-bar" style="height:' + h + 'px"></div><span>' + monthNamesShort[idx] + '</span></div>';
  }).join('');

  const totalScheduled = totalWashed + totalWaiting;
  const completionPct = totalScheduled ? Math.round((totalWashed / totalScheduled) * 100) : 0;

  const warrantyRows = [
    { label: 'ประกัน 1 ปี', count: warrantyGroups['12'], color: '#0ea5e9' },
    { label: 'ประกัน 2 ปี', count: warrantyGroups['24'], color: '#2563eb' },
    { label: 'ประกัน 3 ปี+', count: warrantyGroups['36+'], color: '#7c3aed' },
    { label: 'ยังไม่ระบุ', count: warrantyGroups['none'], color: '#94a3b8' }
  ].map(w => {
    const pct = total ? Math.round((w.count / total) * 100) : 0;
    return '<div class="dash-bar-row"><span>' + w.label + '</span><div class="dash-bar-track"><div class="dash-bar-fill" style="width:' + pct + '%;background:' + w.color + '"></div></div><strong>' + w.count + '</strong></div>';
  }).join('');

  panel.innerHTML =
    '<article class="dash-card"><h3>สัดส่วนสถานะงาน <small>' + total + ' รายการ</small></h3><div class="dash-bars">' + statusRows + '</div></article>' +
    '<article class="dash-card"><h3>ปริมาณนัดล้างรายเดือน (รวมทุกรอบ) <small>ม.ค.–ธ.ค.</small></h3><div class="dash-month-chart">' + monthCols + '</div></article>' +
    '<article class="dash-card"><h3>ความคืบหน้ารอบล้างรวม <small>สำเร็จ ' + completionPct + '%</small></h3>' +
      '<div class="dash-kpi-row">' +
        '<div class="dash-kpi dash-kpi-washed"><strong>' + totalWashed + '</strong><span>ล้างแล้ว (รอบ)</span></div>' +
        '<div class="dash-kpi dash-kpi-waiting"><strong>' + totalWaiting + '</strong><span>รอนัดหมาย (รอบ)</span></div>' +
        '<div class="dash-kpi dash-kpi-cancelled"><strong>' + totalCancelled + '</strong><span>ยกเลิก (รอบ)</span></div>' +
      '</div>' +
      '<div class="dash-progress-wrap"><div class="dash-progress-label"><span>อัตราความคืบหน้า</span><span>' + totalWashed + ' / ' + totalScheduled + ' รอบ (' + completionPct + '%)</span></div>' +
      '<div class="dash-progress-track"><div class="dash-progress-fill" style="width:' + completionPct + '%"></div></div></div></article>' +
    '<article class="dash-card"><h3>สัดส่วนระยะรับประกัน <small>แบ่งตามแพ็กเกจ</small></h3><div class="dash-bars">' + warrantyRows + '</div></article>';
}
function populateYearFilter(records) {
  const sel = $('filter-year');
  if (!sel) return;
  const currentVal = sel.value || 'all';
  const years = new Set();
  for (const job of records) {
    if (job.start && job.start.length >= 4) years.add(job.start.slice(0, 4));
    for (const r of (job.rounds || [])) {
      if (r.due && r.due.length >= 4) years.add(r.due.slice(0, 4));
    }
  }
  const sortedYears = [...years].filter(y => /^\d{4}$/.test(y)).sort();
  sel.innerHTML = '<option value="all">ทุกปี พ.ศ.</option>' +
    sortedYears.map(y => '<option value="' + y + '">ปี พ.ศ. ' + (Number(y) + 543) + '</option>').join('');
  sel.value = sortedYears.includes(currentVal) ? currentVal : 'all';
}

function filterJobs(indexedJobs, filter, query) {
  const warrantyFilter = $('filter-warranty')?.value || 'all';
  const yearFilter = $('filter-year')?.value || 'all';
  const monthFilter = $('filter-month')?.value || 'all';
  const roundFilter = $('filter-round')?.value || 'all';
  return indexedJobs.filter(({job,status,index}) => {
    if (activeAuditFilter && !activeAuditFilter.ids.has(job.id)) return false;
    if (warrantyFilter === '12' && job.warrantyMonths !== 12) return false;
    if (warrantyFilter === '24' && job.warrantyMonths !== 24) return false;
    if (warrantyFilter === '36+' && (job.warrantyMonths == null || job.warrantyMonths < 36)) return false;
    if (warrantyFilter === 'none' && job.warrantyMonths != null) return false;
    if (yearFilter !== 'all') {
      const hasYear = (job.start && job.start.startsWith(yearFilter)) ||
        (job.rounds || []).some(r => r.due && r.due.startsWith(yearFilter));
      if (!hasYear) return false;
    }
    if (monthFilter !== 'all') {
      const hasMonth = (job.start && job.start.slice(5, 7) === monthFilter) ||
        (job.rounds || []).some(r => r.due && r.due.slice(5, 7) === monthFilter);
      if (!hasMonth) return false;
    }
    if (roundFilter !== 'all') {
      const targetRoundIdx = Number(roundFilter) - 1;
      if (index !== targetRoundIdx) return false;
    }
    return (filter === 'all' || filter === status) &&
      (job.name.toLowerCase().includes(query) || job.site.toLowerCase().includes(query));
  });
}
function computeLocalAudit(records) {
  const seen = new Map();
  const duplicateIds = new Set(), missingStartIds = new Set(), missingWarrantyIds = new Set(),
    unscheduledIds = new Set(), washedMissingDoneIds = new Set();
  for (const rec of records) {
    const key = rec.name.trim().toLowerCase() + '||' + rec.site.trim().toLowerCase();
    if (seen.has(key)) { duplicateIds.add(seen.get(key)); duplicateIds.add(rec.id); }
    else seen.set(key, rec.id);
    if (!rec.start) missingStartIds.add(rec.id);
    if (rec.warrantyMonths == null) missingWarrantyIds.add(rec.id);
    if (upcoming(rec).status === 'unset') unscheduledIds.add(rec.id);
    if (rec.rounds.some(r => roundStatus(r) === 'washed' && !r.done)) washedMissingDoneIds.add(rec.id);
  }
  return {
    totalJobs: records.length,
    issues: {
      duplicates: duplicateIds.size,
      missingStart: missingStartIds.size,
      missingWarranty: missingWarrantyIds.size,
      unscheduled: unscheduledIds.size,
      washedMissingDone: washedMissingDoneIds.size
    },
    ids: {
      duplicates: [...duplicateIds],
      missingStart: [...missingStartIds],
      missingWarranty: [...missingWarrantyIds],
      unscheduled: [...unscheduledIds],
      washedMissingDone: [...washedMissingDoneIds]
    }
  };
}
function renderAuditBanner() {
  const banner = $('audit-banner');
  if (!lastAuditReport || !available) { banner.hidden = true; return; }
  banner.hidden = false;
  const {issues, ids} = lastAuditReport;
  const totalIssues = issues.duplicates + issues.missingStart + issues.missingWarranty + issues.unscheduled + issues.washedMissingDone;
  const chips = [
    {key:'duplicates', label:'ชื่อซ้ำกัน'},
    {key:'missingStart', label:'ไม่มีวันเริ่มประกัน'},
    {key:'missingWarranty', label:'ไม่มีระยะประกัน'},
    {key:'unscheduled', label:'ยังจัดตารางไม่ครบ'},
    {key:'washedMissingDone', label:'ล้างแล้วไม่ระบุวันที่จริง'}
  ].filter(c => issues[c.key] > 0);
  if (!chips.length) {
    banner.innerHTML = '<strong>ผลตรวจความถูกต้อง:</strong> ข้อมูลครบถ้วน ไม่พบรายการผิดปกติ (' + lastAuditReport.totalJobs + ' รายการ) <button type="button" class="audit-chip" data-audit-close="1">ซ่อน</button>';
    return;
  }
  banner.innerHTML = '<strong>ตรวจพบจุดควรตรวจสอบ (' + totalIssues + '):</strong>' +
    chips.map(c => '<button type="button" class="audit-chip has-issue" data-audit-key="' + c.key +
      '" aria-pressed="' + (activeAuditFilter?.key === c.key) + '">' + c.label + ' (' + issues[c.key] + ')</button>').join('') +
    (activeAuditFilter ? '<button type="button" class="audit-chip" data-audit-clear="1">ล้างตัวกรอง</button>' : '') +
    '<button type="button" class="audit-chip" data-audit-close="1">ปิด</button>';
  banner.querySelectorAll('[data-audit-key]').forEach(btn => btn.onclick = () => {
    const key = btn.dataset.auditKey;
    activeAuditFilter = activeAuditFilter?.key === key ? null : {key, ids: new Set(ids[key])};
    currentPage = 1;
    render();
  });
  const clearBtn = banner.querySelector('[data-audit-clear]');
  if (clearBtn) clearBtn.onclick = () => { activeAuditFilter = null; currentPage = 1; render(); };
  banner.querySelector('[data-audit-close]').onclick = () => { activeAuditFilter = null; lastAuditReport = null; render(); };
}
function indexedSchedule() {
  return sortedJobs().map((job,i) => ({job, number:i+1, ...upcoming(job)}));
}
function render() {
  updateToday();
  const filter = $('filter').value, query = $('query').value.trim().toLowerCase();
  const indexedJobs = indexedSchedule();
  if (available) populateYearFilter(jobsOnFile);
  $('total').textContent = available ? indexedJobs.length.toLocaleString('th-TH') : '–';
  for (const status of ['soon','late','done']) {
    $(status).textContent = available ? indexedJobs.filter(item => item.status === status).length : '–';
  }
  document.querySelectorAll('.stat').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.status === filter)));
  const warrantyFilter = $('filter-warranty')?.value || 'all';
  const yearFilter = $('filter-year')?.value || 'all';
  const monthFilter = $('filter-month')?.value || 'all';
  const roundFilter = $('filter-round')?.value || 'all';
  const rows = filterJobs(indexedJobs, filter, query);
  if (available && filter === 'all' && warrantyFilter === 'all' && yearFilter === 'all' && monthFilter === 'all' && roundFilter === 'all' && !query && !activeAuditFilter) {
    for (let number = rows.length + 1; number <= minSlots; number++) rows.push({number});
  }
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  currentPage = Math.min(currentPage,pageCount);
  const start = (currentPage-1)*pageSize, visible = rows.slice(start,start+pageSize);
  $('rows').innerHTML = visible.map(({job,number,status}) => {
    if (!job) return '<tr class="placeholder"><td>' + number + '</td><td>—</td>' + '<td>—</td>'.repeat(12) + '</tr>';
    return '<tr><td>' + number + '</td><td class="customer"><strong>' + escapeText(job.name) + '</strong><small>' + (job.site === job.name ? '' : escapeText(job.site)) +
      '</small></td><td class="table-center">' + formatDate(job.start) + '</td><td class="table-center">' + formatWarranty(job) + '</td>' +
      job.rounds.map(round => '<td>' + renderRound(round) + '</td>').join('') + '<td>' + badge(status) + '</td><td class="job-note">' +
      (job.notes ? escapeText(job.notes) : '—') + '</td><td>' + jobActions(job) + '</td></tr>';
  }).join('');
  $('mobile-rows').innerHTML = visible.map(({job,number,status,index,due}) => {
    if (!job) return '<div class="mobile-row mobile-row-empty"><span class="mobile-number">' + number + '</span><span class="mobile-meta">—</span></div>';
    const siteSub = job.site === job.name ? '' : '<small>' + escapeText(job.site) + '</small>';
    return '<article class="mobile-row">' +
      '<div class="mobile-row-head">' +
        '<span class="mobile-number" aria-label="ลำดับที่ ' + number + '">' + number + '</span>' +
        '<div class="mobile-title"><strong>' + escapeText(job.name) + '</strong>' + siteSub + '</div>' +
        badge(status) +
      '</div>' +
      '<div class="customer">' +
      (due ? '<p class="mobile-meta">ครั้งที่ ' + (index+1) + ' · ' + formatDate(due) + '</p>' : '') +
      (job.warrantyMonths == null ? '' : '<p class="mobile-meta">รับประกัน ' + formatWarranty(job) + '</p>') +
      '<details class="mobile-rounds"><summary><span>ไทม์ไลน์รอบล้าง</span>' + renderRoundDots(job.rounds) + '</summary>' +
      renderRoundTimeline(job.rounds, false) + '</details>' +
      (job.notes ? '<p class="job-note mobile-note"><strong>หมายเหตุ</strong> ' + escapeText(job.notes) + '</p>' : '') +
      '</div>' + jobActions(job) + '</article>';
  }).join('');
  $('empty').hidden = !available || (indexedJobs.length > 0 && rows.length > 0);
  $('empty').textContent = indexedJobs.length ? 'ไม่พบรายการที่ตรงกับการค้นหา' : 'ยังไม่มีรายการลูกค้า เริ่มจากเพิ่มรายการหรือนำเข้าไฟล์ CSV';
  $('display-count').textContent = available && rows.length ? 'แสดงลำดับ ' + (start+1) + '–' + (start+visible.length) + ' จาก ' + rows.length : '';
  $('page').textContent = currentPage + ' / ' + pageCount;
  $('prev').disabled = currentPage <= 1;
  $('next').disabled = currentPage >= pageCount;
  $('add').disabled = !available;
  $('open-dashboard-btn').disabled = !available || !indexedJobs.length;
  $('file-menu-btn').disabled = !available;
  $('import').disabled = !available;
  $('audit-btn').disabled = !available || !indexedJobs.length;
  $('export').disabled = !available || !indexedJobs.length;
  $('print').disabled = $('export').disabled;
  renderAnalyticsDashboard(indexedJobs);
  renderAuditBanner();
}
let toastTimer = null;
function showToast(text, error = false) {
  const el = $('toast');
  if (!el || !text) return;
  el.textContent = (error ? '⚠ ' : '✓ ') + text;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}
function message(element, text, error = false) {
  element.hidden = !text;
  element.textContent = text;
  element.classList.toggle('error',error);
}
let activeSettings = null;
function applyWebSettings(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  activeSettings = cfg;
  if (Number.isInteger(cfg.soonMonths) && cfg.soonMonths >= 1 && cfg.soonMonths <= 12) {
    soonMonths = cfg.soonMonths;
  }
  if (Number.isInteger(cfg.pageSize) && cfg.pageSize >= 20 && cfg.pageSize <= 500) {
    pageSize = cfg.pageSize;
  }
  if (cfg.webTitle) {
    $('main-title').textContent = cfg.webTitle;
    document.title = cfg.webTitle + ' | ' + (cfg.companyName || 'อันวาแอนด์โค');
  }
  if (cfg.companyName) $('brand-company').textContent = cfg.companyName;
  if (cfg.subtitle) $('main-subtitle').textContent = cfg.subtitle;
  $('schedule-footnote').textContent = 'ใกล้ถึงกำหนดคือวันนัดตั้งแต่วันนี้ถึงอีก ' + soonMonths + ' เดือน · ล้างเสร็จแล้วเมื่อล้างครบจำนวนรอบตามระยะประกัน';
  if (cfg.roundStatuses && typeof cfg.roundStatuses === 'object') {
    Object.assign(roundStatuses, cfg.roundStatuses);
    document.querySelectorAll('.status-legend .round-status').forEach(el => {
      for (const key of ['waiting', 'washed', 'cancelled']) {
        if (el.classList.contains(key) && roundStatuses[key]) el.textContent = roundStatuses[key];
      }
    });
    for (let i = 0; i < roundCount; i++) {
      const sel = fields['status' + i];
      if (!sel) continue;
      for (const opt of sel.options) {
        if (opt.value && roundStatuses[opt.value]) opt.textContent = roundStatuses[opt.value];
      }
    }
  }
  const mBanner = $('maintenance-banner');
  if (cfg.maintenanceMode) {
    mBanner.hidden = false;
    mBanner.textContent = cfg.maintenanceMessage || 'ระบบกำลังปรับปรุงข้อมูลชั่วคราว';
  } else {
    mBanner.hidden = true;
  }
}

const LOCAL_CACHE_KEY = 'anva_bootstrap_cache_v1';
function readLocalCache() {
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writeLocalCache(jobs, settings) {
  try {
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify({
      savedAt: Date.now(),
      jobs: Array.isArray(jobs) ? jobs : jobsOnFile,
      settings: settings || activeSettings
    }));
  } catch {}
}

async function refresh() {
  $('refresh').disabled = true;
  const cached = !available ? readLocalCache() : null;
  if (cached && Array.isArray(cached.jobs) && cached.jobs.length) {
    if (cached.settings) applyWebSettings(cached.settings);
    available = true;
    jobsOnFile = cached.jobs;
    render();
    message($('notice'), 'กำลังอัปเดตข้อมูลล่าสุด…');
  } else {
    message($('notice'),'กำลังโหลดรายการ…');
  }
  const revision = lastMutation;
  try {
    let boot;
    try {
      boot = await callBackend('app.bootstrap');
    } catch (bootErr) {
      if (bootErr.status === 404) {
        const rows = await callBackend('jobs.list');
        boot = { jobs: rows, settings: null };
      } else {
        throw bootErr;
      }
    }
    if (revision !== lastMutation) return;
    if (boot.settings) applyWebSettings(boot.settings);
    available = true;
    jobsOnFile = boot.jobs || [];
    writeLocalCache(jobsOnFile, boot.settings || activeSettings);
    message($('notice'),'');
  } catch (e) {
    if (revision !== lastMutation) return;
    message($('notice'),e.message,true);
  }
  finally { $('refresh').disabled = false; render(); }
}

const jobForm = $('job-form');
const fields = jobForm.elements;
const generatedRounds = new Set();
const editedRounds = new Set();
const photoSlotCount = roundCount * 2;
const photoLabel = slot => slot % 2 === 0 ? 'รูปก่อนล้าง' : 'รูปหลังล้าง';
const photoSlotInfo = slot => ({round: Math.floor(slot / 2) + 1, phase: slot % 2 === 0 ? 'before' : 'after'});
function photoFields(i) {
  return '<div class="round-photos" id="photos-' + i + '"><label>' + photoLabel(i) +
    '<div class="photo-upload-row"><input type="file" multiple accept="image/jpeg,image/png,image/webp" id="photo-input-' + i +
    '"><button type="button" id="photo-clear-' + i + '" class="icon-button photo-clear-btn" hidden title="ล้างรูปที่รออัปโหลด" aria-label="ล้างรูปที่รออัปโหลด">' +
    icon('trash') + '</button></div></label><p class="help" id="photo-queued-' + i +
    '"></p><div class="photo-gallery" id="photo-gallery-' + i + '"></div></div>';
}
$('round-inputs').innerHTML = Array.from({length:roundCount},(_,i) =>
  '<div class="round-form"><strong>ครั้งที่ ' + (i+1) + '</strong><label>กำหนดล้าง<input name="due' + i +
  '" type="hidden"></label><label>สถานะ<select name="status' +
  i + '" aria-label="สถานะครั้งที่ ' + (i+1) + '"><option value="">ตามข้อมูลวันที่</option>' +
  Object.entries(roundStatuses).map(([value]) => '<option value="' + value + '">' + roundStatusText(value) + '</option>').join('') +
  '</select></label>' + photoFields(i*2) + photoFields(i*2+1) + '</div>').join('');

/* === Thai BE Date Picker (พ.ศ. ไทย เช่น 1 ธ.ค. 2569) === */
const thaiMonthsFull = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
const thaiWeekdays = ['อา','จ','อ','พ','พฤ','ศ','ส'];
const dateButtons = new Map();

function syncDateButton(name) {
  const input = fields[name];
  const wrap = dateButtons.get(name);
  if (!input || !wrap) return;
  const val = input.value || '';
  wrap.btn.textContent = val ? formatDate(val) : 'เลือกวันที่ (พ.ศ.)';
  wrap.btn.classList.toggle('is-empty', !val);
  wrap.clear.hidden = !val;
}

function setDateFieldValue(name, isoDate, fireChange = false) {
  const input = fields[name];
  if (!input) return;
  input.value = isoDate || '';
  syncDateButton(name);
  if (fireChange) input.dispatchEvent(new Event('change', { bubbles: true }));
}

let activeCalendarPopup = null;
function closeThaiCalendar() {
  if (activeCalendarPopup) {
    activeCalendarPopup.remove();
    activeCalendarPopup = null;
  }
}

function openThaiCalendar(name, anchorBtn) {
  closeThaiCalendar();
  const dialogBody = $('job-dialog').querySelector('.dialog-body');
  const currentIso = fields[name]?.value || '';
  const baseParts = (validDate(currentIso) ? currentIso : (today || '2026-12-01')).split('-').map(Number);
  let viewYear = baseParts[0];
  let viewMonth = baseParts[1] - 1;

  const pop = document.createElement('div');
  pop.className = 'thai-cal-popover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'เลือกวันที่ พ.ศ.');

  const renderCal = () => {
    const beYear = viewYear + 543;
    const firstDay = new Date(Date.UTC(viewYear, viewMonth, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    const yearOpts = [];
    for (let y = 2015; y <= 2045; y++) {
      yearOpts.push('<option value="' + y + '"' + (y === viewYear ? ' selected' : '') + '>พ.ศ. ' + (y + 543) + '</option>');
    }
    const cells = [];
    for (let b = 0; b < firstDay; b++) cells.push('<span class="thai-cal-blank"></span>');
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = viewYear + '-' + String(viewMonth + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
      const isSelected = iso === fields[name].value;
      const isToday = iso === today;
      cells.push('<button type="button" class="thai-cal-day' + (isSelected ? ' is-selected' : '') + (isToday ? ' is-today' : '') +
        '" data-iso="' + iso + '">' + d + '</button>');
    }
    pop.innerHTML =
      '<div class="thai-cal-head">' +
        '<button type="button" class="thai-cal-nav" data-nav="-1" aria-label="เดือนก่อนหน้า">‹</button>' +
        '<div class="thai-cal-ym"><strong>' + thaiMonthsFull[viewMonth] + '</strong><select class="thai-cal-year" aria-label="เลือกปี พ.ศ.">' + yearOpts.join('') + '</select></div>' +
        '<button type="button" class="thai-cal-nav" data-nav="1" aria-label="เดือนถัดไป">›</button>' +
      '</div>' +
      '<div class="thai-cal-weekdays">' + thaiWeekdays.map(w => '<span>' + w + '</span>').join('') + '</div>' +
      '<div class="thai-cal-grid">' + cells.join('') + '</div>' +
      '<div class="thai-cal-foot"><button type="button" class="thai-cal-today">วันนี้ (' + formatDate(today) + ')</button><button type="button" class="thai-cal-close">ปิด</button></div>';

    pop.querySelectorAll('[data-nav]').forEach(btn => btn.onclick = () => {
      viewMonth += Number(btn.dataset.nav);
      if (viewMonth < 0) { viewMonth = 11; viewYear--; }
      if (viewMonth > 11) { viewMonth = 0; viewYear++; }
      renderCal();
    });
    pop.querySelector('.thai-cal-year').onchange = e => {
      viewYear = Number(e.target.value);
      renderCal();
    };
    pop.querySelectorAll('[data-iso]').forEach(btn => btn.onclick = () => {
      setDateFieldValue(name, btn.dataset.iso, true);
      closeThaiCalendar();
    });
    pop.querySelector('.thai-cal-today').onclick = () => {
      setDateFieldValue(name, today, true);
      closeThaiCalendar();
    };
    pop.querySelector('.thai-cal-close').onclick = closeThaiCalendar;
  };

  renderCal();
  dialogBody.appendChild(pop);
  activeCalendarPopup = pop;
  const anchorRect = anchorBtn.getBoundingClientRect();
  const bodyRect = dialogBody.getBoundingClientRect();
  const top = anchorRect.bottom - bodyRect.top + dialogBody.scrollTop + 6;
  const left = Math.max(8, Math.min(anchorRect.left - bodyRect.left, bodyRect.width - 296));
  pop.style.top = top + 'px';
  pop.style.left = left + 'px';
}

for (const name of ['start', ...Array.from({length:roundCount}, (_,i) => 'due' + i)]) {
  const input = fields[name];
  if (!input) continue;
  const wrap = document.createElement('div');
  wrap.className = 'thai-date-wrap';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'thai-date-btn is-empty';
  btn.textContent = 'เลือกวันที่ (พ.ศ.)';
  btn.onclick = () => {
    if (activeCalendarPopup && activeCalendarPopup.dataset.for === name) closeThaiCalendar();
    else { openThaiCalendar(name, btn); if (activeCalendarPopup) activeCalendarPopup.dataset.for = name; }
  };
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'thai-date-clear';
  clear.textContent = '×';
  clear.setAttribute('aria-label', 'ล้างวันที่');
  clear.hidden = true;
  clear.onclick = () => setDateFieldValue(name, '', true);
  wrap.append(btn, clear);
  input.insertAdjacentElement('afterend', wrap);
  dateButtons.set(name, { btn, clear });
}
$('job-dialog').addEventListener('close', closeThaiCalendar);
const photoQueue = Array.from({length:photoSlotCount},()=>[]);
const photoCursor = Array(photoSlotCount);
const photoDataCache = new Map();
let photoView;

const viewer = $('photo-viewer');
let viewerSlot = 0, viewerIndex = 0, viewerBusy = false;
const viewerLinks = () => [...$('photo-gallery-'+viewerSlot).querySelectorAll('a')];
function renderPhotoViewer() {
  const links = viewerLinks(), link = links[viewerIndex];
  if (!link) return;
  const img = $('viewer-image');
  const src = link.dataset.dataUrl || link.querySelector('img')?.src || '';
  if (src && img.src !== src) img.src = src;
  img.alt = photoLabel(viewerSlot)+' ครั้งที่ '+(Math.floor(viewerSlot/2)+1)+' รูปที่ '+(viewerIndex+1);
  $('viewer-title').textContent = photoLabel(viewerSlot)+' · ครั้งที่ '+(Math.floor(viewerSlot/2)+1);
  $('viewer-count').textContent = (viewerIndex+1)+' / '+links.length+(photoCursor[viewerSlot]?' รูปที่โหลดแล้ว':'');
  const driveLink = $('viewer-drive-link');
  if (link.dataset.driveUrl) {
    driveLink.href = link.dataset.driveUrl;
    driveLink.hidden = false;
  } else {
    driveLink.hidden = true;
  }
  $('viewer-prev').disabled = viewerIndex === 0;
  $('viewer-next').disabled = viewerBusy || (viewerIndex === links.length-1 && !photoCursor[viewerSlot]);
}
function openPhotoViewer(slot, link) {
  viewerSlot = slot;
  viewerIndex = viewerLinks().indexOf(link);
  renderPhotoViewer();
  viewer.showModal();
}
async function movePhoto(step) {
  if (!viewer.open || viewerBusy || viewerIndex+step<0) return;
  if (viewerIndex+step >= viewerLinks().length && photoCursor[viewerSlot]) {
    viewerBusy = true;
    renderPhotoViewer();
    try { await photoView?.loads[viewerSlot]; }
    finally { viewerBusy = false; }
  }
  if (!viewer.open) return;
  if (viewerIndex+step < viewerLinks().length) viewerIndex += step;
  renderPhotoViewer();
}
$('viewer-prev').onclick = () => movePhoto(-1);
$('viewer-next').onclick = () => movePhoto(1);
viewer.addEventListener('keydown',event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  movePhoto(event.key==='ArrowLeft'?-1:1);
});
let swipeStart;
$('viewer-image').addEventListener('touchstart',event => {
  swipeStart = event.touches.length===1 ? event.touches[0] : null;
},{passive:true});
$('viewer-image').addEventListener('touchend',event => {
  if (!swipeStart) return;
  const end = event.changedTouches[0];
  const dx = end.clientX-swipeStart.clientX, dy = end.clientY-swipeStart.clientY;
  swipeStart = null;
  if (Math.abs(dx)>=45 && Math.abs(dx)>Math.abs(dy)) movePhoto(dx<0?1:-1);
},{passive:true});
viewer.addEventListener('close',()=>{swipeStart=null; $('viewer-image').removeAttribute('src');});
function syncPhotoQueueUi(i) {
  const count = photoQueue[i].length;
  $('photo-queued-' + i).textContent = count ? count + ' รูปรออัปโหลด' : '';
  $('photo-clear-' + i).hidden = count === 0;
}
for (let i=0;i<photoSlotCount;i++) {
  $('photo-input-'+i).onchange = event => {
    const allowed = new Set(['image/jpeg','image/png','image/webp']);
    const rejected = [];
    for (const file of event.target.files) {
      if (!allowed.has(file.type)) { rejected.push(file.name + ' (รองรับเฉพาะ JPG/PNG/WebP)'); continue; }
      if (file.size > 10*1024*1024) { rejected.push(file.name + ' (ขนาดเกิน 10 MB)'); continue; }
      photoQueue[i].push({file,id:crypto.randomUUID()});
    }
    syncPhotoQueueUi(i);
    if (rejected.length) message($('job-error'), 'ไฟล์ไม่ผ่านเงื่อนไข: ' + rejected.join(', '), true);
    event.target.value = '';
  };
  $('photo-clear-'+i).onclick = () => {
    photoQueue[i].length=0;
    syncPhotoQueueUi(i);
  };
}
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('อ่านไฟล์รูปไม่สำเร็จ'));
    reader.readAsDataURL(file);
  });
}
async function compressImageIfLarge(file) {
  if (!file || file.size <= 1.5 * 1024 * 1024 || typeof createImageBitmap !== 'function') {
    return fileToBase64(file);
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 1920;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) { bitmap.close(); return fileToBase64(file); }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const outType = file.type === 'image/png' ? 'image/jpeg' : file.type;
    const compressed = canvas.toDataURL(outType, 0.84);
    const approxBytes = Math.ceil((compressed.length - compressed.indexOf(',') - 1) * 0.75);
    return approxBytes < file.size ? compressed : fileToBase64(file);
  } catch {
    return fileToBase64(file);
  }
}
async function fetchPhotoDataUrl(jobId, round, phase, photoId) {
  const cacheKey = jobId + ':' + round + ':' + phase + ':' + photoId;
  if (photoDataCache.has(cacheKey)) return photoDataCache.get(cacheKey);
  let data;
  try {
    data = await callBackend('photos.get', {jobId, round, phase, photoId});
  } catch {
    await new Promise(resolve => setTimeout(resolve, 400));
    data = await callBackend('photos.get', {jobId, round, phase, photoId});
  }
  photoDataCache.set(cacheKey, data);
  return data;
}
async function loadStoredPhotos(view,i) {
  const gallery = $('photo-gallery-'+i);
  const {round, phase} = photoSlotInfo(i);
  const current = () => photoView === view && $('job-dialog').open;
  try {
    let cursor = null;
    do {
      const page = await callBackend('photos.list', {jobId: view.job.id, round, phase, cursor: cursor || ''});
      if (!current()) return;
      for (const fileMeta of page.files) {
        const photoId = typeof fileMeta === 'string' ? fileMeta : fileMeta.id;
        const driveUrl = typeof fileMeta === 'object' ? (fileMeta.driveUrl || '') : '';
        const link = document.createElement('a'), img = document.createElement('img');
        link.href = driveUrl || '#';
        if (driveUrl) link.dataset.driveUrl = driveUrl;
        link.onclick = event => { event.preventDefault(); openPhotoViewer(i,link); };
        img.alt = photoLabel(i)+' ครั้งที่ '+round;
        img.loading = 'lazy';
        const thumbnail = document.createElement('div');
        thumbnail.className = 'photo-thumbnail';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'photo-remove';
        remove.textContent = '×';
        remove.setAttribute('aria-label', 'ลบ'+photoLabel(i)+' ครั้งที่ '+round+' รูปนี้');
        remove.onclick = async () => {
          if (!confirm('ลบรูปนี้ออกจากรายการทันทีหรือไม่?')) return;
          remove.disabled = true;
          try {
            await callBackend('photos.delete', {jobId: view.job.id, round, phase, photoId});
            photoDataCache.delete(view.job.id + ':' + round + ':' + phase + ':' + photoId);
            if (current() && viewer.open && viewerSlot === i) viewer.close();
            thumbnail.remove();
          } catch {
            remove.disabled = false;
            if (current()) alert('ลบรูปไม่สำเร็จ กรุณาลองใหม่');
          }
        };
        link.append(img);
        thumbnail.append(link,remove);
        gallery.append(thumbnail);

        fetchPhotoDataUrl(view.job.id, round, phase, photoId)
          .then(photoData => {
            if (!current()) return;
            img.src = photoData.dataUrl;
            link.dataset.dataUrl = photoData.dataUrl;
            if (photoData.driveUrl) link.dataset.driveUrl = photoData.driveUrl;
            if (viewer.open && viewerSlot === i) renderPhotoViewer();
          })
          .catch(() => {
            if (!current()) return;
            img.alt = 'โหลดรูปไม่สำเร็จ';
          });
      }
      cursor = page.cursor;
      photoCursor[i] = cursor;
      if (viewer.open && viewerSlot === i) renderPhotoViewer();
    } while (cursor && current());
  } catch {
    if (!current()) return;
    photoCursor[i] = null;
    const warning = document.createElement('span');
    warning.textContent = 'โหลดรูปไม่ครบ กรุณาเปิดรายการใหม่';
    gallery.append(warning);
    if (viewer.open && viewerSlot === i) renderPhotoViewer();
  }
}
function showRoundPhotos(i) {
  $('photos-'+(i*2+1)).hidden = fields['status'+i].value !== 'washed';
}
async function uploadRoundPhotos(job) {
  for (let i=0;i<photoSlotCount;i++) {
    const {round, phase} = photoSlotInfo(i);
    if (phase === 'after' && roundStatus(job.rounds[round - 1]) !== 'washed') continue;
    while (photoQueue[i].length) {
      const {file,id} = photoQueue[i][0];
      const base64 = await compressImageIfLarge(file);
      await callBackend('photos.upload', {jobId: job.id, round, phase, photoId: id, base64});
      photoQueue[i].shift();
      syncPhotoQueueUi(i);
    }
  }
}
function openJob(job) {
  editing = job;
  generatedRounds.clear();
  editedRounds.clear();
  photoDataCache.clear();
  jobForm.reset();
  message($('job-error'),'');
  $('job-title').textContent = job ? 'แก้ไขรายการล้างแผง' : 'เพิ่มรายการล้างแผง';
  const metaEl = $('job-meta');
  if (job && (job.updatedAt || job.updatedBy || job.revision)) {
    metaEl.hidden = false;
    metaEl.textContent = 'รหัส: ' + job.id.slice(0, 8) + '… · ฉบับที่ ' + job.revision +
      (job.updatedAt ? ' · แก้ไขล่าสุด ' + job.updatedAt.replace('T', ' ').slice(0, 19) : '') +
      (job.updatedBy ? ' โดย ' + job.updatedBy : '');
  } else {
    metaEl.hidden = true;
    metaEl.textContent = '';
  }
  fields.customer.value = job?.name || '';
  fields.worksite.value = job?.site || '';
  setDateFieldValue('start', job?.start || '', false);
  fields.notes.value = job?.notes || '';
  fields.years.value = warrantyYears(job?.warrantyMonths);
  for (let i = 0; i < roundCount; i++) {
    const round = job?.rounds[i];
    setDateFieldValue('due' + i, round?.due || '', false);
    fields['status' + i].value = round ? (round.status || (isComplete(round) ? 'washed' : '')) : '';
  }
  for (let i=0;i<photoSlotCount;i++) {
    photoQueue[i].length=0;
    photoCursor[i]=null;
    $('photo-gallery-'+i).replaceChildren();
    syncPhotoQueueUi(i);
  }
  for (let i=0;i<roundCount;i++) showRoundPhotos(i);
  updateFormSmartHints();
  $('job-dialog').showModal();
  photoView = job ? {job,loads:[]} : null;
  if (photoView) {
    const view = photoView;
    for (let i=0;i<photoSlotCount;i++) view.loads[i]=loadStoredPhotos(view,i);
  }
}
function fillSuggestedDates() {
  let dates = [];
  try { dates = suggestedDueDates(fields.start.value, monthsFromYears(fields.years.value)); }
  catch { return; }

  for (const i of generatedRounds) setDateFieldValue('due' + i, '', false);
  generatedRounds.clear();
  for (const [i,date] of dates.entries()) {
    const target = fields['due'+i];
    const status = fields['status'+i].value;
    if (editedRounds.has(i) || target.value || editing?.rounds[i]?.done || (status && status !== 'waiting')) continue;
    const otherDates = Array.from({length:roundCount},(_,j) => fields['due'+j].value);
    if (otherDates.some((value,j) => value && (j<i && value>date || j>i && value<date))) continue;
    setDateFieldValue('due' + i, date, false);
    generatedRounds.add(i);
  }
}
function updateFormSmartHints() {
  const nameKey = fields.customer.value.trim().toLowerCase();
  const siteKey = fields.worksite.value.trim().toLowerCase();
  const dupWarn = $('job-duplicate-warn');
  if (nameKey && siteKey) {
    const dup = jobsOnFile.find(j => j.id !== editing?.id &&
      j.name.trim().toLowerCase() === nameKey && j.site.trim().toLowerCase() === siteKey);
    if (dup) {
      dupWarn.hidden = false;
      dupWarn.textContent = 'คำเตือน: พบชื่อลูกค้าและหน้างานนี้อยู่แล้วในระบบ (รหัส ' + dup.id.slice(0, 8) + '…) กรุณาตรวจสอบก่อนบันทึกซ้ำ';
    } else {
      dupWarn.hidden = true;
    }
  } else {
    dupWarn.hidden = true;
  }

  const previewEl = $('job-warranty-preview');
  try {
    const months = monthsFromYears(fields.years.value);
    const startVal = fields.start.value;
    if (validDate(startVal) && months !== null && months > 0) {
      const endVal = dateAfterMonths(startVal, months);
      const count = warrantyRoundOffsets(months).length;
      previewEl.hidden = false;
      previewEl.textContent = 'วันครบประกันโดยประมาณ: ' + formatDate(endVal) + ' · รอบล้างตามประกัน: ' + count + ' ครั้ง';
    } else {
      previewEl.hidden = true;
    }
  } catch (err) {
    previewEl.hidden = false;
    previewEl.textContent = err.message;
  }

  // Real-time chronological check for round due dates
  let prev = '';
  let orderError = '';
  for (let i = 0; i < roundCount; i++) {
    const due = fields['due' + i].value;
    if (due && prev && due < prev) {
      orderError = 'กำหนดล้างครั้งที่ ' + (i + 1) + ' ต้องอยู่หลังหรือวันเดียวกับรอบก่อนหน้า';
      break;
    }
    if (due) prev = due;
  }
  message($('job-error'), orderError, Boolean(orderError));
}
fields.customer.addEventListener('input', updateFormSmartHints);
fields.worksite.addEventListener('input', updateFormSmartHints);
fields.start.addEventListener('change', () => { fillSuggestedDates(); updateFormSmartHints(); });
fields.years.addEventListener('change', () => { fillSuggestedDates(); updateFormSmartHints(); });
$('fill-dates').onclick = () => { fillSuggestedDates(); updateFormSmartHints(); };
for (let i=0; i<roundCount; i++) {
  for (const key of ['due','status']) fields[key+i].addEventListener('change', () => {
    if (key === 'status') showRoundPhotos(i);
    editedRounds.add(i);
    generatedRounds.delete(i);
    updateFormSmartHints();
  });
}
jobForm.onsubmit = async event => {
  event.preventDefault();
  const button = $('job-save');
  button.disabled = true;
  button.dataset.loading = 'true';
  button.setAttribute('aria-busy', 'true');
  for (let i=0;i<photoSlotCount;i++) {
    $('photo-input-'+i).disabled=true;
    $('photo-clear-'+i).disabled=true;
  }
  message($('job-error'),'');
  try {
    const job = cleanJob({name:fields.customer.value,site:fields.worksite.value,start:fields.start.value,end:editing?.end,
      notes: fields.notes.value,
      warrantyMonths: monthsFromYears(fields.years.value),
      rounds:Array.from({length:roundCount},(_,i) => {
        const status = fields['status'+i].value;
        const due = fields['due'+i].value;
        let done = !status || status === 'washed' ? (editing?.rounds[i]?.done || '') : '';
        if (status === 'washed' && due && !done) done = today;
        return {due,done,status};
      })});
    for (let i=0;i<photoSlotCount;i++) {
      if (i%2===1 && roundStatus(job.rounds[Math.floor(i/2)]) !== 'washed') continue;
      if (photoQueue[i].some(({file})=>file.size>10*1024*1024))
        throw new Error('รูปแต่ละไฟล์ต้องมีขนาดไม่เกิน 10 MB');
    }
    if (editing) {
      const updated = await callBackend('jobs.update', {id: editing.id, job: {...job, revision: editing.revision}});
      jobsOnFile = jobsOnFile.map(record => record.id === updated.id ? updated : record);
      editing = updated;
    } else {
      const created = await callBackend('jobs.create', {jobs: [job]});
      jobsOnFile.push(...created);
      $('query').value = '';
      $('filter').value = 'all';
      editing = jobsOnFile.at(-1);
      const newId = editing.id;
      currentPage = Math.floor(sortedJobs().findIndex(record => record.id === newId) / pageSize) + 1;
    }
    lastMutation++;
    try { await uploadRoundPhotos(editing); }
    catch (error) {
      render();
      throw new Error('บันทึกรายการแล้ว แต่ยังอัปโหลดรูปไม่ครบ · '+error.message);
    }
    $('job-dialog').close();
    writeLocalCache(jobsOnFile, activeSettings);
    message($('notice'),'บันทึกรายการแล้ว');
    showToast('บันทึกข้อมูลเรียบร้อยแล้ว');
    render();
  } catch (e) { message($('job-error'),e.message,true); }
  finally {
    button.disabled = false;
    delete button.dataset.loading;
    button.removeAttribute('aria-busy');
    for (let i=0;i<photoSlotCount;i++) {
      $('photo-input-'+i).disabled=false;
      $('photo-clear-'+i).disabled=false;
    }
  }
};

const roundLabels = Array.from({length:roundCount},(_,i) => 'ครั้งที่ '+(i+1));
const csvHeaders = ['ลำดับ','ชื่อลูกค้า','หน้างาน','วันเริ่มประกัน','จำนวนปีที่รับประกัน',...roundLabels,
  ...roundLabels.map(label => 'สถานะ'+label),'สถานะ','หมายเหตุ'];
function csvCell(value) {
  const text = String(value ?? '');
  const safe = text !== '-' && /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"','""') + '"';
}
function downloadCsv(filename, rows) {
  const csv = '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}
function parseCsv(raw) {
  const input = raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  const delimiter = input.split('\n',1)[0].includes('\t') ? '\t' : ',';
  const out = [];
  let row = [], cell = '', quoted = false, closed = false;
  for (let i=0; i<input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i+1] === '"') { cell += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else cell += ch;
    } else if (ch === delimiter || ch === '\n') {
      row.push(cell.trim());
      cell = '';
      closed = false;
      if (ch === '\n') { out.push(row); row = []; }
    } else if (ch === '"' && !cell && !closed) quoted = true;
    else if (closed || ch === '"') throw new Error('เครื่องหมายอัญประกาศในไฟล์ CSV ไม่ถูกต้อง');
    else cell += ch;
  }
  if (quoted) throw new Error('เครื่องหมายอัญประกาศในไฟล์ CSV ปิดไม่ครบ');
  row.push(cell.trim());
  out.push(row);
  return out;
}
function csvDate(input) {
  if (!input || input === '—' || input === '-') return '';
  const value = input.replace(/[๐-๙]/g, digit => '๐๑๒๓๔๕๖๗๘๙'.indexOf(digit));
  let year, month, day;
  const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const thai = value.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (iso) [,year,month,day] = iso;
  else if (thai) [,day,month,year] = thai;
  else throw new Error('อ่านวันที่ ' + input + ' ไม่ได้');
  const normalized = String(+year >= 2400 ? +year-543 : +year).padStart(4,'0') + '-' + month.padStart(2,'0') + '-' + day.padStart(2,'0');
  if (!validDate(normalized)) throw new Error('วันที่ ' + input + ' ไม่ถูกต้อง');
  return normalized;
}
function importRows(text) {
  const [header,...rows] = parseCsv(text);
  const column = (...names) => header.findIndex(label => names.includes(label));
  const customer = column('ชื่อลูกค้า','ลูกค้า','ชื่อ-นามสกุล','ชื่อลูกค้า / หน้างาน','ลูกค้า / หน้างาน');
  const site = column('หน้างาน','ชื่อหน้างาน','โครงการ','ชื่อโครงการ');
  if (customer < 0 || site < 0) throw new Error('ไฟล์ต้องมีคอลัมน์ชื่อลูกค้าและหน้างาน ใช้แม่แบบเพื่อให้หัวคอลัมน์ตรงกัน');
  const start = column('วันเริ่มประกัน','วันที่เริ่มประกัน'), end = column('วันเสร็จสิ้น','วันที่เสร็จสิ้น','วันสิ้นสุดประกัน');
  const dueCols = roundLabels.map(label => column(label,'กำหนดล้าง'+label));
  const doneCols = roundLabels.map(label => column('ล้างจริง'+label,'วันที่ล้างจริง'+label));
  const statusCols = roundLabels.map(label => column('สถานะ'+label));
  const monthsColumn = column('ระยะประกัน (เดือน)');
  const yearsColumn = column('จำนวนปีที่รับประกัน','ประกัน (ปี)');
  const statusesByLabel = Object.fromEntries(Object.entries(roundStatuses).map(([key,label]) => [label,key]));
  statusesByLabel['-'] = 'unspecified';
  const notesColumn = column('หมายเหตุ');
  const normalize = value => (value || '').replace(/^'(?=[\s]*[=+\-@])/,'');
  return rows.flatMap((row,i) => {
    const allCols = [customer,site,start,end,...dueCols,...doneCols,...statusCols,monthsColumn,yearsColumn,notesColumn];
    if (!allCols.some(index => row[index])) return [];
    try {
      return [suggestEmptySchedule(cleanJob({name:normalize(row[customer]),site:normalize(row[site]),start:csvDate(row[start]),end:csvDate(row[end]),
        notes:normalize(row[notesColumn]),
        warrantyMonths: row[yearsColumn] ? monthsFromYears(row[yearsColumn]) : (row[monthsColumn] ? Number(row[monthsColumn]) : null),
        rounds:dueCols.map((due,index) => ({due:csvDate(row[due]),done:csvDate(row[doneCols[index]]),
          status:statusesByLabel[normalize(row[statusCols[index]])] || ''}))}))];
    } catch (e) { throw new Error('แถวที่ ' + (i+2) + ' · ' + e.message); }
  });
}
$('template').onclick = () => downloadCsv('ANVA-cleaning-template.csv',[csvHeaders]);
$('export').onclick = () => {
  const rows = sortedJobs().map((job,i) => [i+1,job.name,job.site,job.start,warrantyYears(job.warrantyMonths),
    ...job.rounds.map(r => r.due), ...job.rounds.map(r => roundStatusText(roundStatus(r))), labels[upcoming(job).status], job.notes]);
  downloadCsv('ANVA-cleaning-' + today + '.csv',[csvHeaders,...rows]);
};
function buildPrintReport() {
  if (!available) return;
  updateToday();
  const filter = $('filter');
  const query = $('query').value.trim();
  const rows = filterJobs(indexedSchedule(), filter.value, query.toLowerCase());
  const filterLabel = filter.selectedOptions[0].textContent;
  const searchLabel = query ? ' · ค้นหา “' + escapeText(query) + '”' : '';
  const heads = ['ลำดับ','ลูกค้า / หน้างาน','วันเริ่มประกัน','จำนวนปีที่รับประกัน',...roundLabels,'สถานะรอบถัดไป','หมายเหตุ'];
  const header = heads.map((head,i) => '<th scope="col"' + (i === 2 || i === 3 ? ' class="table-center"' : '') + '>' + head + '</th>').join('');
  const body = rows.map(({job,number,status}) => '<tr><td>' + number + '</td><td><strong>' + escapeText(job.name) + '</strong>' +
    (job.site === job.name ? '' : '<br>' + escapeText(job.site)) + '</td><td class="table-center">' + formatDate(job.start) + '</td><td class="table-center">' +
    formatWarranty(job) + '</td>' + job.rounds.map(round => '<td>' + renderRound(round) + '</td>').join('') +
    '<td>' + labels[status] + '</td><td class="job-note">' + (job.notes ? escapeText(job.notes) : '-') + '</td></tr>').join('');
  const companyTitle = escapeText(activeSettings?.companyName || 'บริษัท อันวาแอนด์โค จำกัด');
  const mainTitle = escapeText(activeSettings?.webTitle || 'ตารางล้างแผงโซลาร์เซลล์');
  $('print-report').innerHTML = '<div class="print-heading"><img src="./anva-logo.png" alt=""><div><h1>' + mainTitle + '</h1>' +
    '<p>' + companyTitle + ' · ' + rows.length + ' รายการ · ' + escapeText(filterLabel) + searchLabel + ' · ' + escapeText(longDate.format(new Date())) + '</p></div></div>' +
    '<table><thead><tr>' + header + '</tr></thead><tbody>' + (body || '<tr><td colspan="'+heads.length+'">ไม่พบรายการที่ตรงกับตัวกรอง</td></tr>') + '</tbody></table>';
}
$('print').onclick = () => {
  buildPrintReport();
  window.print();
};
window.addEventListener('beforeprint',buildPrintReport);
$('import-form').onsubmit = async event => {
  event.preventDefault();
  const button = $('import-save');
  const file = $('file').files[0];
  if (!file) return;
  button.disabled = true;
  message($('import-error'),'');
  try {
    if (file.size > 2000000) throw new Error('ไฟล์มีขนาดใหญ่เกินไป');
    const batch = importRows(await file.text());
    if (!batch.length) throw new Error('ไม่พบรายการลูกค้าในไฟล์');
    if (batch.length > 1000) throw new Error('นำเข้าได้สูงสุด 1,000 รายการต่อไฟล์');
    const created = await callBackend('jobs.create', {jobs: batch});
    jobsOnFile.push(...created);
    lastMutation++;
    $('query').value = '';
    $('filter').value = 'all';
    currentPage = 1;
    $('import-dialog').close();
    message($('notice'),'นำเข้าแล้ว ' + batch.length + ' รายการ');
    render();
  } catch (e) { message($('import-error'),e.message,true); }
  finally { button.disabled = false; }
};
function closeFileMenu() {
  const list = $('file-menu-list'), btn = $('file-menu-btn');
  if (list) list.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}
$('file-menu-btn').onclick = event => {
  event.stopPropagation();
  const list = $('file-menu-list'), btn = $('file-menu-btn');
  const nextOpen = list.hidden;
  list.hidden = !nextOpen;
  btn.setAttribute('aria-expanded', String(nextOpen));
};
document.addEventListener('click', event => {
  if (!event.target.closest('.file-menu-wrap')) closeFileMenu();
});
$('file-menu-list').addEventListener('click', closeFileMenu);

$('add').onclick = () => openJob(null);
$('open-dashboard-btn').onclick = () => {
  dashboardMode = !dashboardMode;
  render();
};
for (const id of ['dash-filter-status','dash-filter-warranty','dash-filter-year','dash-filter-month']) {
  $(id).onchange = () => { syncTableFiltersFromDashboard(); render(); };
}
$('dash-reset-filters').onclick = () => {
  $('filter').value = 'all';
  $('filter-warranty').value = 'all';
  $('filter-year').value = 'all';
  $('filter-month').value = 'all';
  $('filter-round').value = 'all';
  $('query').value = '';
  activeAuditFilter = null;
  currentPage = 1;
  render();
};
$('import').onclick = () => {
  $('import-form').reset();
  message($('import-error'),'');
  $('import-dialog').showModal();
};
for (const button of document.querySelectorAll('.close-dialog')) button.onclick = () => {
  const dialog = button.closest('dialog');
  if (!dialog.querySelector('button[type=submit]').disabled) dialog.close();
};
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('cancel',event => {
  if (dialog.querySelector('button[type=submit]').disabled) event.preventDefault();
});
let deleting = null;
function openDelete(job) {
  deleting = job;
  $('delete-name').textContent = job.site === job.name ? job.name : job.name + ' · ' + job.site;
  message($('delete-error'),'');
  $('delete-dialog').showModal();
}
$('delete-form').onsubmit = async event => {
  event.preventDefault();
  if (!deleting) return;
  const button = $('delete-confirm');
  const {id,revision} = deleting;
  button.disabled = true;
  message($('delete-error'),'');
  try {
    await callBackend('jobs.delete', {id, revision});
    lastMutation++;
    jobsOnFile = jobsOnFile.filter(job => job.id !== id);
    $('delete-dialog').close();
    writeLocalCache(jobsOnFile, activeSettings);
    message($('notice'),'ลบรายการแล้ว');
    showToast('ลบรายการเรียบร้อยแล้ว');
    render();
    $('notice').focus();
  } catch (e) { message($('delete-error'),e.message,true); }
  finally { button.disabled = false; }
};
let viewingJob = null;
async function openDetail(job) {
  viewingJob = job;
  const info = upcoming(job);
  const endDate = job.end || (validDate(job.start) && job.warrantyMonths ? dateAfterMonths(job.start, job.warrantyMonths) : '');
  $('detail-title').textContent = (job.site && job.site !== job.name) ? (job.name + ' · ' + job.site) : job.name;

  $('detail-body').innerHTML =
    '<section class="detail-section"><h3>1. ข้อมูลลูกค้าและหน้างาน</h3><div class="detail-grid">' +
      '<div class="detail-item"><small>ชื่อลูกค้า</small><strong>' + escapeText(job.name) + '</strong></div>' +
      '<div class="detail-item"><small>หน้างาน</small><strong>' + escapeText(job.site) + '</strong></div>' +
      '<div class="detail-item"><small>สถานะรอบถัดไป</small>' + badge(info.status) + '</div>' +
    '</div></section>' +
    '<section class="detail-section"><h3>2. การรับประกันและหมายเหตุ</h3><div class="detail-grid">' +
      '<div class="detail-item"><small>วันเริ่มประกัน</small><strong>' + formatDate(job.start) + '</strong></div>' +
      '<div class="detail-item"><small>วันครบประกัน</small><strong>' + formatDate(endDate) + '</strong></div>' +
      '<div class="detail-item"><small>ระยะเวลารับประกัน</small><strong>' + formatWarranty(job) + '</strong></div>' +
      '<div class="detail-item"><small>หมายเหตุ</small><span>' + (job.notes ? escapeText(job.notes) : '—') + '</span></div>' +
    '</div></section>' +
    '<section class="detail-section"><h3>3. รอบการล้างทั้ง 7 ครั้ง และภาพประกอบ</h3>' +
      '<p class="help detail-photos-status" id="detail-photos-status">กำลังตรวจสอบรูปภาพจาก Google Drive…</p>' +
      renderDetailRoundTimeline(job.rounds) +
    '</section>';

  $('detail-dialog').showModal();

  const statusEl = $('detail-photos-status');
  const slots = [];
  for (let r = 1; r <= roundCount; r++) {
    slots.push({ round: r, phase: 'before', label: 'ก่อนล้าง' });
    slots.push({ round: r, phase: 'after', label: 'หลังล้าง' });
  }
  const results = await Promise.all(slots.map(async s => {
    try {
      const page = await callBackend('photos.list', { jobId: job.id, round: s.round, phase: s.phase, cursor: '' });
      return { ...s, files: page.files || [] };
    } catch {
      return { ...s, files: [] };
    }
  }));
  if (viewingJob !== job || !$('detail-dialog').open) return;

  const byRound = new Map();
  for (let r = 1; r <= roundCount; r++) byRound.set(r, { before: [], after: [] });
  for (const item of results) {
    if (byRound.has(item.round)) byRound.get(item.round)[item.phase] = item.files;
  }

  let roundsWithPhotos = 0;
  for (let r = 1; r <= roundCount; r++) {
    const pair = byRound.get(r);
    if (!pair.before.length && !pair.after.length) continue;
    roundsWithPhotos++;
    const container = $('detail-round-photos-' + r);
    if (!container) continue;
    container.hidden = false;
    container.replaceChildren();

    const rowEl = document.createElement('div');
    rowEl.className = 'round-photo-pair';

    for (const phase of ['before', 'after']) {
      const colEl = document.createElement('div');
      colEl.className = 'round-photo-col';
      const files = pair[phase];
      const title = document.createElement('h4');
      title.textContent = (phase === 'before' ? 'ก่อนล้าง' : 'หลังล้าง') + (files.length ? ' (' + files.length + ')' : '');
      colEl.append(title);

      if (!files.length) {
        const empty = document.createElement('div');
        empty.className = 'round-photo-empty';
        empty.textContent = phase === 'before' ? 'ยังไม่มีภาพก่อนล้าง' : 'ยังไม่มีภาพหลังล้าง';
        colEl.append(empty);
      } else {
        const grid = document.createElement('div');
        grid.className = 'round-photo-thumbs';
        for (const fileMeta of files) {
          const photoId = typeof fileMeta === 'string' ? fileMeta : fileMeta.id;
          const a = document.createElement('a');
          a.className = 'is-loading';
          a.href = (typeof fileMeta === 'object' && fileMeta.driveUrl) ? fileMeta.driveUrl : '#';
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.title = 'ครั้งที่ ' + r + ' · ' + (phase === 'before' ? 'ก่อนล้าง' : 'หลังล้าง') + ' (คลิกเพื่อดูขนาดเต็ม)';
          const img = document.createElement('img');
          img.alt = 'ครั้งที่ ' + r + ' ' + (phase === 'before' ? 'ก่อนล้าง' : 'หลังล้าง');
          img.loading = 'lazy';
          img.hidden = true;
          a.append(img);
          grid.append(a);
          fetchPhotoDataUrl(job.id, r, phase, photoId).then(pd => {
            if (viewingJob !== job || !$('detail-dialog').open) return;
            img.src = pd.dataUrl;
            img.hidden = false;
            a.classList.remove('is-loading');
            if (pd.driveUrl) a.href = pd.driveUrl;
          }).catch(() => {
            if (viewingJob !== job || !$('detail-dialog').open) return;
            a.classList.remove('is-loading');
            a.classList.add('is-error');
            img.remove();
            const fallback = document.createElement('span');
            fallback.className = 'round-photo-fallback';
            fallback.textContent = 'เปิดรูปใน Drive';
            a.append(fallback);
          });
        }
        colEl.append(grid);
      }
      rowEl.append(colEl);
    }
    container.append(rowEl);
  }

  if (statusEl) {
    if (!roundsWithPhotos) {
      statusEl.textContent = 'ยังไม่มีรูปภาพแนบในรายการนี้';
    } else {
      statusEl.textContent = 'พบรูปภาพประกอบ ' + roundsWithPhotos + ' รอบ · คลิกที่ภาพเพื่อดูขนาดเต็ม';
    }
  }
}
$('detail-edit').onclick = () => {
  const job = viewingJob;
  $('detail-dialog').close();
  if (job) openJob(job);
};

for (const container of [$('rows'),$('mobile-rows')]) container.onclick = event => {
  const button = event.target.closest('[data-view],[data-edit],[data-delete]');
  if (!button) return;
  const job = jobsOnFile.find(item => item.id === (button.dataset.view || button.dataset.edit || button.dataset.delete));
  if (!job) return;
  if (button.dataset.view) openDetail(job);
  else if (button.dataset.delete) openDelete(job);
  else openJob(job);
};
function resetPage() { currentPage = 1; render(); }
$('query').oninput = resetPage;
$('filter').onchange = resetPage;
$('filter-warranty').onchange = resetPage;
$('filter-year').onchange = resetPage;
$('filter-month').onchange = resetPage;
$('filter-round').onchange = resetPage;
$('refresh').onclick = refresh;
$('audit-btn').onclick = async () => {
  const btn = $('audit-btn');
  btn.disabled = true;
  try {
    lastAuditReport = await callBackend('jobs.audit');
  } catch {
    lastAuditReport = computeLocalAudit(jobsOnFile);
  } finally {
    btn.disabled = !available || !jobsOnFile.length;
    activeAuditFilter = null;
    currentPage = 1;
    render();
  }
};
function changePage(offset) {
  currentPage += offset;
  render();
  document.querySelector('.table-scroll').scrollTop = 0;
  $('mobile-rows').scrollTop = 0;
}
$('prev').onclick = () => changePage(-1);
$('next').onclick = () => changePage(1);
for (const button of document.querySelectorAll('.stat')) button.onclick = () => {
  $('filter').value = button.dataset.status;
  resetPage();
};
render();
refresh();

/* === Mobile PWA Install Prompt & Service Worker === */
(function initPwaInstall() {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  const btn = $('install-app-btn');
  const banner = $('install-banner');
  const goBtn = $('install-banner-go');
  const closeBtn = $('install-banner-close');
  const descEl = $('install-banner-desc');
  if (!btn || !banner) return;

  const DISMISS_KEY = 'anva_install_dismissed_v1';
  let deferredPrompt = null;

  const isStandalone = () =>
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true;

  const isIosSafari = () => {
    const ua = navigator.userAgent || '';
    const isIos = /iPhone|iPad|iPod/i.test(ua);
    const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
    return isIos && isSafari;
  };

  const hideAll = () => {
    btn.hidden = true;
    banner.hidden = true;
  };

  if (isStandalone()) {
    hideAll();
    return;
  }

  const showBanner = () => {
    if (isStandalone()) return;
    if (isIosSafari() && !deferredPrompt) {
      descEl.textContent = 'แตะปุ่ม แชร์ (Share) ด้านล่าง แล้วเลือก "เพิ่มไปยังหน้าจอโฮม"';
      goBtn.textContent = 'เข้าใจแล้ว';
    } else {
      descEl.textContent = 'เปิดใช้งานได้รวดเร็วเหมือนแอปจากหน้าจอหลัก';
      goBtn.textContent = 'ติดตั้งแอป';
    }
    banner.hidden = false;
  };

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (isStandalone()) {
      hideAll();
      return;
    }
    btn.hidden = false;
    try {
      if (!localStorage.getItem(DISMISS_KEY)) showBanner();
    } catch { showBanner(); }
  });

  if (isIosSafari()) {
    btn.hidden = false;
    try {
      if (!localStorage.getItem(DISMISS_KEY)) showBanner();
    } catch { showBanner(); }
  }

  const triggerInstall = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice.catch(() => null);
      deferredPrompt = null;
      if (choice && choice.outcome === 'accepted') {
        hideAll();
        return;
      }
      banner.hidden = true;
      return;
    }
    if (isIosSafari()) {
      showBanner();
    }
  };

  btn.onclick = triggerInstall;
  goBtn.onclick = () => {
    if (isIosSafari() && !deferredPrompt) {
      banner.hidden = true;
      try { localStorage.setItem(DISMISS_KEY, '1'); } catch {}
      return;
    }
    triggerInstall();
  };
  closeBtn.onclick = () => {
    banner.hidden = true;
    try { localStorage.setItem(DISMISS_KEY, '1'); } catch {}
  };

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    hideAll();
    toast('ติดตั้งแอป ANVA Care เรียบร้อยแล้ว');
  });

  if (window.matchMedia) {
    const mq = window.matchMedia('(display-mode: standalone)');
    if (mq.addEventListener) mq.addEventListener('change', () => { if (isStandalone()) hideAll(); });
  }
})();
