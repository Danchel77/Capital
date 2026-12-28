// Простой процент со дня после открытия по дату возврата включительно.
function depositInterest(amount, rate, start, end) {
  const day = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  let cursor = day(start) + 86400000;
  const stop = day(end) + 86400000;
  let sum = 0;
  while (cursor < stop) {
    const year = new Date(cursor).getUTCFullYear();
    const next = Date.UTC(year + 1, 0, 1);
    const until = Math.min(stop, next);
    sum += (((amount * rate) / 100) * (until - cursor)) / (next - Date.UTC(year, 0, 1));
    cursor = until;
  }
  return Math.round(sum * 100) / 100;
}

function depositMembers() {
  const members = new Map();
  const user = window.auth?.currentUser || window.currentUser;
  if (user?.uid) members.set(user.uid, Cache.userProfile?.displayName || user.displayName || 'Я');
  for (const member of Cache.family?.members || [])
    if (member.uid) members.set(member.uid, member.name || members.get(member.uid) || 'Участник');
  return members;
}
function fillDepositOwner(id, dep) {
  const select = document.getElementById(id);
  const people = depositMembers();
  const selected = dep
    ? dep.ownerUid || ''
    : (window.auth?.currentUser || window.currentUser)?.uid || '';
  if (selected && !people.has(selected)) people.set(selected, dep.ownerName || 'Бывший участник');
  select.replaceChildren(new Option('Не указан', ''));
  for (const [uid, name] of people) select.add(new Option(name, uid));
  select.value = selected;
  select.selectedOptions[0].defaultSelected = true;
}
function depositOwner(id) {
  const select = document.getElementById(id);
  return { ownerUid: select.value, ownerName: select.value ? select.selectedOptions[0].text : '' };
}
function addInterestPayment(payment) {
  const row = document.createElement('div');
  row.className = 'flex gap-2 items-center';
  row.innerHTML =
    '<input aria-label="Дата выплаты" class="min-w-0 flex-1 p-2 text-xs bg-white/5 rounded-xl h-11" type="date" required><input aria-label="Проценты в рублях" class="min-w-0 flex-1 p-2 text-xs bg-white/5 rounded-xl h-11" inputmode="decimal" placeholder="Сумма, ₽" required><button type="button" class="w-11 h-11 text-zinc-400 text-lg" aria-label="Убрать выплату">×</button>';
  row.children[0].max = formatDateStr(new Date(), 'yyyy-MM-dd');
  row.children[0].value = payment?.date || row.children[0].max;
  row.children[1].value = payment ? String(payment.amount).replace('.', ',') : '';
  row.children[2].onclick = () => row.remove();
  document.getElementById('dep-payments').append(row);
}
function readInterestPayment(date, input, start) {
  const value = input.value.trim().replace(/\s/g, '');
  if (
    !date ||
    date < start ||
    date > formatDateStr(new Date(), 'yyyy-MM-dd') ||
    !/^\d+([.,]\d{1,2})?$/.test(value)
  )
    throw Error('Проверьте дату выплаты и сумму процентов');
  return { date, amount: getUnformattedVal(value) };
}
function incomeReport(deposits, year, rates, today = new Date()) {
  const groups = new Map();
  const payments = [];
  let received = 0,
    forecast = 0,
    unverified = 0;
  for (const d of deposits) {
    const uid = d.ownerUid || '';
    const row = groups.get(uid) || {
      uid,
      name: d.ownerName || 'Не указан',
      received: 0,
      eligible: 0,
      eligibleForecast: 0,
      forecast: 0,
    };
    groups.set(uid, row);
    let paid = 0;
    for (const p of d.interestPayments || []) {
      const cents = Math.round(p.amount * 100);
      paid += cents;
      if (Number(p.date.slice(0, 4)) !== year) continue;
      payments.push({ uid, name: d.ownerName, deposit: d.name, date: p.date, cents });
      row.received += cents;
      if (d.rate > 1) row.eligible += cents;
      received += cents;
    }
    if (Number(d.rawEnd?.slice(0, 4)) !== year) continue;
    if (d.isClosed) {
      if (!d.interestPayments?.length)
        unverified += Math.round((d.interestEarned ?? d.expectedInterest) * 100);
    } else {
      const due = Math.max(0, Math.round(d.expectedInterest * 100) - paid);
      row.forecast += due;
      if (d.rate > 1) row.eligibleForecast += due;
      forecast += due;
    }
  }
  const count = year === today.getFullYear() ? today.getMonth() + 1 : 12;
  const values = Array.from(
    { length: count },
    (_, m) => rates?.[year + '-' + String(m + 1).padStart(2, '0')]
  );
  const max = values.every(v => Number.isFinite(v) && v > 0) ? Math.max(...values) : null;
  return {
    rows: [...groups.values()],
    payments,
    received,
    forecast,
    unverified,
    max,
    limit: max === null ? null : Math.round(max * 1000000),
  };
}
function openDepositIncome() {
  const panel = document.getElementById('dep-income-panel');
  document.getElementById('dep-income-year').replaceChildren();
  panel.showModal();
  renderDepositIncome();
  document.getElementById('dep-income-body').scrollTop = 0;
}
function renderDepositIncome() {
  const panel = document.getElementById('dep-income-panel');
  if (!panel) return;
  const data = Cache.deposits || [];
  const now = new Date().getFullYear();
  const money = cents => formatMoney(cents / 100);
  const current = incomeReport(data, now, marketRatesState.firstDayRates);
  document.getElementById('dep-income-label').textContent = 'Проценты за ' + now;
  document.getElementById('dep-income-total').textContent = money(current.received);
  if (!panel.open) return;
  const years = new Set([now, now - 1]);
  for (const d of data)
    for (const date of [d.rawEnd, ...(d.interestPayments || []).map(p => p.date)])
      if (date) years.add(Number(date.slice(0, 4)));
  const select = document.getElementById('dep-income-year');
  const year = years.has(+select.value) ? +select.value : now;
  select.replaceChildren(
    ...[...years].sort((a, b) => b - a).map(y => new Option(y, y, false, y === year))
  );
  const r = year === now ? current : incomeReport(data, year, marketRatesState.firstDayRates);
  const names = depositMembers();
  for (const [uid, name] of names)
    if (!r.rows.some(row => row.uid === uid))
      r.rows.push({ uid, name, received: 0, eligible: 0, forecast: 0 });
  const history = r.payments
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(
      p => `
  <div class="py-2 border-t border-white/[0.06] flex items-center justify-between gap-2 text-xs">
    <div class="min-w-0"><p class="truncate">${escapeHtml(p.deposit || 'Вклад')}</p><p class="text-zinc-400 mt-1 truncate">${formatDateStr(p.date, 'd MMM')} · ${escapeHtml(names.get(p.uid) || p.name || 'Не указан')}</p></div>
    <span class="font-mono tabular-nums">${money(p.cents)}</span>
  </div>`
    )
    .join('');
  const rows = r.rows
    .filter(row => row.uid || row.received || row.forecast)
    .map(row => {
      const rest = r.limit - row.eligible;
      const excess = (row.eligibleForecast || 0) - rest;
      const warn = row.uid && r.limit && rest >= 0 && excess > 0 && !window.isPrivacyModeEnabled;
      const hint = !row.uid
        ? 'Укажите владельца в карточке вклада'
        : r.limit === null
          ? 'Нет данных ЦБ'
          : window.isPrivacyModeEnabled
            ? 'До порога •••'
            : (rest < 0 ? 'Сверх порога ' : 'До порога ') + money(Math.abs(rest));
      const width =
        window.isPrivacyModeEnabled || !row.uid || !r.limit
          ? 0
          : Math.min(100, (row.eligible / r.limit) * 100);
      return `<div class="py-3 border-t border-white/[0.06]">
    <div class="flex justify-between gap-2 text-sm"><b class="truncate">${escapeHtml(names.get(row.uid) || row.name)}</b><span class="font-mono tabular-nums whitespace-nowrap">${money(row.received)}</span></div>
    ${row.uid && r.limit ? `<div class="mt-2 h-1 rounded-full overflow-hidden bg-white/10"><div class="h-full ${rest < 0 ? 'bg-amber-400' : 'bg-emerald-500'}" style="width:${width}%"></div></div>` : ''}
    <div class="text-xs text-zinc-400 mt-1.5 flex flex-wrap justify-between gap-1"><span>${hint}</span>${row.forecast ? '<span>Ожидается ' + money(row.forecast) + '</span>' : ''}</div>
    ${warn ? '<p class="text-xs text-amber-400 mt-2">Прогноз превышения · ' + money(excess) + '</p>' : ''}</div>`;
    })
    .join('');
  document.getElementById('dep-income-body').innerHTML = `
 <div class="flex flex-wrap justify-between gap-2 mb-5 mt-2">
 <div><p class="text-xs text-zinc-400">Получено за год</p><p class="text-xl font-mono tabular-nums text-emerald-400">${money(r.received)}</p></div>
 <div><p class="text-xs text-zinc-400">Ещё ожидается</p><p class="text-xl font-mono tabular-nums">${money(r.forecast)}</p></div></div>
 <p class="text-[11px] text-zinc-400 font-semibold uppercase tracking-wider mb-2">По членам семьи</p>
 ${rows}
 <div class="pt-4 border-t border-white/[0.06]">
 <p class="text-xs leading-relaxed text-zinc-300">${r.limit ? 'Порог на человека · ' + money(r.limit) + ' (' + formatPercent(r.max) + ' × 1 млн ₽)' : 'Порог пока неизвестен'}</p></div>
 <p class="text-xs text-zinc-400 mt-2 leading-relaxed">Учитываем выплаты по дате получения. Прогноз предполагает выплату остатка в конце срока.${r.unverified ? ' Старые закрытые вклады на ' + money(r.unverified) + ' процентов требуют подтверждения в редакторе.' : ''}</p>
 <details class="text-xs text-zinc-400"><summary class="py-3 cursor-pointer text-zinc-300">Как считается порог</summary>Берём максимум ключевой ставки ЦБ на первое число каждого прошедшего и текущего месяца года. До декабря порог может вырасти. Это ориентир по внесённым рублёвым вкладам со ставкой выше 1% без особых правил для долгосрочных вкладов, эскроу и изменения ставки. Для полной картины нужны проценты по всем банкам и счетам.</details>
 ${history ? '<details class="border-t border-white/[0.06]"><summary class="text-sm cursor-pointer font-semibold py-3">История выплат · ' + r.payments.length + '</summary>' + history + '</details>' : ''}`;
}
Object.assign(window, {
  depositInterest,
  fillDepositOwner,
  depositOwner,
  addInterestPayment,
  readInterestPayment,
  renderDepositIncome,
  openDepositIncome,
});
