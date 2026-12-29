'use strict';

// ---------- تست‌های آفلاین منطق بات (بدون شبکه) ----------

const assert = require('assert');
const config = require('./config');
const { filterStockRows, buildOverlap, rankOverlap, parseReportDate, summarizeReportDates, isNonStockInstrument } = require('./analyze');
const { overlapLine, parseChatIds } = require('./telegram');

const passed = [];
function test(name, fn) {
  fn();
  passed.push(name);
}

// ---------- فیلتر ردیف‌های غیرسهامی ----------
test('جدول طبقه‌بندی صنعت، ETF/آپشن/اوراق/سپرده را حذف و سهام/هلدینگ را نگه می‌دارد', () => {
  const industries = new Map([
    ['فملی', 'فلزات اساسی'],
    ['شستا', 'شرکتهای چند رشته ای صنعتی'],
    ['وصندوق', 'شرکتهای چند رشته ای صنعتی'],            // هلدینگ واقعی — باید بماند
    ['آبنوس', 'صندوق سرمایه گذاری قابل معامله'],          // ETF
    ['اختیارخ خودرو', 'اختیارخ'],                          // آپشن
    ['سپرده بانکی', 'سپرده بانکی'],                        // سپرده
    ['گواهی شمش طلا', 'طلا'],                              // کالا/گواهی
    ['اراد', 'اوراق تامین مالی'],                          // اوراق
    ['بیمه', 'بیمه وصندوق بازنشستگی به جزتامین اجتماعی'], // صنعت واقعی با کلمهٔ صندوق — باید بماند
  ]);
  const rows = [
    { symbol: 'فملی', weightPct: 10 },
    { symbol: 'شستا', weightPct: 2 },
    { symbol: 'وصندوق', weightPct: 3 },
    { symbol: 'آبنوس', weightPct: 2 },
    { symbol: 'اختیارخ خودرو', weightPct: 1 },
    { symbol: 'سپرده بانکی', weightPct: 1 },
    { symbol: 'گواهی شمش طلا', weightPct: 0.5 },
    { symbol: 'اراد', weightPct: 0.6 },
    { symbol: 'بیمه', weightPct: 1 },
    { symbol: '', weightPct: 5 },
  ];
  const out = filterStockRows(rows, { industries });
  assert.deepStrictEqual(out.map(r => r.symbol), ['فملی', 'شستا', 'وصندوق', 'بیمه']);
});

test('بدون جدول طبقه‌بندی: نام‌های توصیفی طولانی و کلیدواژه‌دار حذف می‌شوند', () => {
  const rows = [
    { symbol: 'فولاد', weightPct: 5 },
    { symbol: 'اختیارخ گواهی سپرده سکه', weightPct: 1 },
    { symbol: 'گواهی سپرده آب گهر ای اصفهان', weightPct: 1 },
    { symbol: 'شمش نقره', weightPct: 1 },
  ];
  const out = filterStockRows(rows, {});
  assert.deepStrictEqual(out.map(r => r.symbol), ['فولاد']);
});

test('کاراکتر RTL داخل صنعت/نماد مقایسه را خراب نمی‌کند', () => {
  assert.strictEqual(isNonStockInstrument('فولاد', '\u202Bاختیارخ\u202C'), true);
  assert.strictEqual(isNonStockInstrument('آبنوس', 'صندوق سرمایه گذاری قابل معامله'), true);
  assert.strictEqual(isNonStockInstrument('ونوین', 'بانکها و موسسات اعتباری'), false);
});

test('نماد ناشناخته در جدول با هیوریستیک قضاوت می‌شود', () => {
  assert.strictEqual(isNonStockInstrument('فن\u200cافزار', ''), false);   // سهام فرابورسی کوتاه
  assert.strictEqual(isNonStockInstrument('اختیارخ گواهی سپرده پیوسته شمش نقره SLAZC', ''), true); // طولانی
  assert.strictEqual(isNonStockInstrument('گواهی سپرده طلا', ''), true);   // کلیدواژه
});

test('حداقل وزن رعایت می‌شود', () => {
  const old = config.MIN_WEIGHT_PCT;
  config.MIN_WEIGHT_PCT = 0.5;
  const out = filterStockRows([{ symbol: 'فملی', weightPct: 0.2 }, { symbol: 'شستا', weightPct: 0.7 }], {});
  config.MIN_WEIGHT_PCT = old;
  assert.deepStrictEqual(out.map(r => r.symbol), ['شستا']);
});

// ---------- شمارش اشتراک ----------
test('هر نماد با تعداد صندوق و وزن کل درست شمرده می‌شود', () => {
  const holdings = new Map([
    ['اهرم', [{ symbol: 'فملی', weightPct: 10 }, { symbol: 'شستا', weightPct: 2 }]],
    ['موج', [{ symbol: 'فملی', weightPct: 5 }, { symbol: 'شپنا', weightPct: 3 }]],
    ['شتاب', [{ symbol: 'فملی', weightPct: 3 }, { symbol: 'شستا', weightPct: 1 }]],
  ]);
  const overlap = buildOverlap(holdings, {});
  assert.strictEqual(overlap.get('فملی').count, 3);
  assert.strictEqual(overlap.get('فملی').totalWeight, 18);
  assert.deepStrictEqual(overlap.get('فملی').funds, ['اهرم', 'موج', 'شتاب']);
  assert.strictEqual(overlap.get('شستا').count, 2);
  assert.strictEqual(overlap.get('شپنا').count, 1);
});

test('نماد تکراری در یک صندوق یک‌بار شمرده و فقط ردیف اولش وزن می‌گیرد', () => {
  const holdings = new Map([
    ['اهرم', [{ symbol: 'فملی', weightPct: 10 }, { symbol: 'فملی', weightPct: 4 }]],
    ['موج', [{ symbol: 'فملی', weightPct: 6 }]],
  ]);
  const overlap = buildOverlap(holdings, {});
  assert.strictEqual(overlap.get('فملی').count, 2);
  assert.strictEqual(overlap.get('فملی').totalWeight, 16); // 10 (اهرم، ردیف اول) + 6 (موج)
});

test('نمادهای حذف‌دستی EXCLUDE_SYMBOLS از نتیجه کنار می‌روند', () => {
  const holdings = new Map([
    ['اهرم', [{ symbol: 'فملی', weightPct: 10 }, { symbol: 'وبملت', weightPct: 5 }]],
    ['موج', [{ symbol: 'فملی', weightPct: 6 }, { symbol: 'وبملت', weightPct: 4 }]],
  ]);
  const overlap = buildOverlap(holdings, { excludeSymbols: ['وبملت'] });
  assert.strictEqual(overlap.size, 1);
  assert.ok(overlap.has('فملی'));
});

// ---------- رتبه‌بندی ----------
test('رتبه‌بندی: تعداد نزولی، تساوی با وزن کل، برش TOP_N', () => {
  const holdings = new Map([
    ['اهرم', [
      { symbol: 'فملی', weightPct: 10 },   // 3 صندوق
      { symbol: 'وبملت', weightPct: 8 },   // 2 صندوق، وزن 14
      { symbol: 'شستا', weightPct: 6 },    // 2 صندوق، وزن 6
      { symbol: 'شپنا', weightPct: 1 },    // 1 صندوق
    ]],
    ['موج', [
      { symbol: 'فملی', weightPct: 4 },
      { symbol: 'وبملت', weightPct: 6 },
      { symbol: 'شستا', weightPct: 0.5 },
    ]],
    ['شتاب', [
      { symbol: 'فملی', weightPct: 2 },
      { symbol: 'وبملت', weightPct: 3 },
      { symbol: 'فولاد', weightPct: 2 }, // 1 صندوق
    ]],
  ]);
  const top = rankOverlap(buildOverlap(holdings, {}), { topN: 3, minFunds: 2 });
  assert.deepStrictEqual(top.map(e => e.symbol), ['وبملت', 'فملی', 'شستا']); // تساوی 3=3 با وزن 17>16
  assert.strictEqual(top[0].count, 3);
  assert.strictEqual(top[0].totalWeight, 17);
  assert.strictEqual(top[1].symbol, 'فملی');
  assert.strictEqual(top[1].totalWeight, 16);
  assert.strictEqual(top[2].totalWeight, 6.5);
  const onlyShared = rankOverlap(buildOverlap(holdings, {}), { topN: 10, minFunds: 2 });
  assert.strictEqual(onlyShared.length, 3); // شپنا و فولاد تک‌صندوق حذف‌اند
});

test('MIN_FUNDS=1 تک‌صندوق‌ها را هم می‌گیرد', () => {
  const holdings = new Map([
    ['اهرم', [{ symbol: 'شپنا', weightPct: 1 }]],
  ]);
  const top = rankOverlap(buildOverlap(holdings, {}), { topN: 5, minFunds: 1 });
  assert.strictEqual(top.length, 1);
  assert.strictEqual(top[0].symbol, 'شپنا');
});

// ---------- قالب پیام (تمپلیت کاربر) ----------
test('خط پیام دقیقاً مطابق تمپلیت «وبملت (5 صندوق)» است', () => {
  assert.strictEqual(overlapLine({ symbol: 'وبملت', count: 5, totalWeight: 12.3 }), 'وبملت (5 صندوق)');
  assert.strictEqual(overlapLine({ symbol: 'شستا', count: 4, totalWeight: 3.2 }), 'شستا (4 صندوق)');
  assert.strictEqual(overlapLine({ symbol: 'فملی', count: 9, totalWeight: 92.44 }, { showWeight: true }), 'فملی (9 صندوق) — وزن کل 92.4٪');
});

// ---------- تاریخ گزارش شمسی ----------
test('پارس تاریخ گزارش شمسی', () => {
  assert.deepStrictEqual(parseReportDate('1405/08'), { year: '1405', monthIndex: 7, label: 'آبان 1405' });
  assert.deepStrictEqual(parseReportDate('1404/1'), { year: '1404', monthIndex: 0, label: 'فروردین 1404' });
  assert.strictEqual(parseReportDate('بدون تاریخ'), null);
});

test('خلاصهٔ تاریخ‌ها: یک ماه و چند ماه', () => {
  assert.strictEqual(summarizeReportDates(['1405/08', '1405/08']), 'آبان 1405');
  assert.strictEqual(summarizeReportDates(['1405/08', '1405/09']), 'آبان و آذر 1405');
  assert.strictEqual(summarizeReportDates([]), null);
});

// ---------- تلگرام ----------
test('parseChatIds چند آی‌دی با کاما و فاصله', () => {
  assert.deepStrictEqual(parseChatIds('111,-222 333;444,'), ['111', '-222', '333', '444']);
  assert.deepStrictEqual(parseChatIds(''), []);
});

console.log(`✅ همهٔ ${passed.length} تست پاس شد.`);
