import assert from 'node:assert';
import {
  buildCalendarDates,
  resolveJobDurationHours,
  getClampedGridInterval,
  assignTimelineLanes,
  GRID_START_HOUR,
  GRID_END_HOUR,
} from '../techDashboardHelpers.ts';

console.log('--- Running TechDashboard Helpers Unit Tests ---');

// 1. Calendar date/week builder: Monday start alignment
{
  // Wednesday, 2026-07-08 -> week Mon 2026-07-06 .. Sun 2026-07-12
  const wedWeek = buildCalendarDates(new Date(2026, 6, 8), 'week');
  assert.deepStrictEqual(wedWeek, [
    '2026-07-06',
    '2026-07-07',
    '2026-07-08',
    '2026-07-09',
    '2026-07-10',
    '2026-07-11',
    '2026-07-12',
  ]);

  // Sunday, 2026-07-12 -> same Mon-Sun week
  const sunWeek = buildCalendarDates(new Date(2026, 6, 12), 'week');
  assert.deepStrictEqual(sunWeek, wedWeek);

  // Monday, 2026-07-06 -> same Mon-Sun week
  const monWeek = buildCalendarDates(new Date(2026, 6, 6), 'week');
  assert.deepStrictEqual(monWeek, wedWeek);
}
console.log('✓ Monday start alignment passed');

// 2. Month/year boundaries & leap-year February
{
  // Cross-year week: Thursday, 2026-12-31 -> Mon 2026-12-28 .. Sun 2027-01-03
  const crossYearWeek = buildCalendarDates(new Date(2026, 11, 31), 'week');
  assert.deepStrictEqual(crossYearWeek, [
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
    '2027-01-03',
  ]);

  // Leap-year February 2024 (29 days)
  const leapFeb = buildCalendarDates(new Date(2024, 1, 15), 'month');
  assert.strictEqual(leapFeb.length, 29);
  assert.strictEqual(leapFeb[0], '2024-02-01');
  assert.strictEqual(leapFeb[28], '2024-02-29');

  // Non-leap-year February 2025 (28 days)
  const nonLeapFeb = buildCalendarDates(new Date(2025, 1, 15), 'month');
  assert.strictEqual(nonLeapFeb.length, 28);
  assert.strictEqual(nonLeapFeb[27], '2025-02-28');
}
console.log('✓ Month/year boundaries and leap-year February passed');

// 3. Duration resolution
{
  assert.strictEqual(resolveJobDurationHours({ duration: 3 }), 3);
  assert.strictEqual(resolveJobDurationHours({ durationHours: 2.6 }), 3);
  assert.strictEqual(resolveJobDurationHours({ duration: 12 }), 12);
  assert.strictEqual(resolveJobDurationHours({}, '4 hours'), 4);
  assert.strictEqual(resolveJobDurationHours({ duration: 0, estimatedDuration: '0 hrs' }), 1);
  assert.strictEqual(resolveJobDurationHours({ duration: -2 }), 1);
  assert.strictEqual(resolveJobDurationHours({ duration: Number.NaN }), 1);
  assert.strictEqual(resolveJobDurationHours({}), 1);
}
console.log('✓ Duration resolution passed');

// 4. Clamped grid bounds & lane overlap assignment
{
  // In-bounds interval
  const inBounds = getClampedGridInterval(9, 2);
  assert.deepStrictEqual(inBounds, {
    clampedStart: 9,
    clampedEnd: 11,
    isPartiallyOutOfGrid: false,
    isFullyOutOfGrid: false,
    isOutOfGridBounds: false,
  });

  // Fully before grid (5 AM - 7 AM -> clamped [7, 8])
  const beforeGrid = getClampedGridInterval(5, 2);
  assert.deepStrictEqual(beforeGrid, {
    clampedStart: GRID_START_HOUR,
    clampedEnd: GRID_START_HOUR + 1,
    isPartiallyOutOfGrid: false,
    isFullyOutOfGrid: true,
    isOutOfGridBounds: true,
  });

  // Fully after grid (8 PM - 10 PM -> clamped [19, 20])
  const afterGrid = getClampedGridInterval(20, 2);
  assert.deepStrictEqual(afterGrid, {
    clampedStart: GRID_END_HOUR - 1,
    clampedEnd: GRID_END_HOUR,
    isPartiallyOutOfGrid: false,
    isFullyOutOfGrid: true,
    isOutOfGridBounds: true,
  });

  // Partially out of grid (6 AM - 9 AM -> clamped [7, 9])
  const partialLeft = getClampedGridInterval(6, 3);
  assert.deepStrictEqual(partialLeft, {
    clampedStart: 7,
    clampedEnd: 9,
    isPartiallyOutOfGrid: true,
    isFullyOutOfGrid: false,
    isOutOfGridBounds: true,
  });

  // Lane packing: two early out-of-hours jobs clamping to [7, 8] and [7, 9] must NOT share lane 0
  const earlyLayout = assignTimelineLanes([
    { id: 'early-1', startHour: 5, durationHours: 2 }, // clamped [7, 8]
    { id: 'early-2', startHour: 6, durationHours: 3 }, // clamped [7, 9]
    { id: 'mid-1', startHour: 8, durationHours: 2 },   // clamped [8, 10] -> fits in lane 0 after early-1
  ]);
  assert.strictEqual(earlyLayout.laneCount, 2);
  assert.strictEqual(earlyLayout.jobs[0].laneIndex, 0);
  assert.strictEqual(earlyLayout.jobs[1].laneIndex, 1);
  assert.strictEqual(earlyLayout.jobs[2].laneIndex, 0);

  // Lane packing: two late out-of-hours jobs clamping to [19, 20] must NOT share lane 0
  const lateLayout = assignTimelineLanes([
    { id: 'late-1', startHour: 19, durationHours: 2 }, // clamped [19, 20]
    { id: 'late-2', startHour: 20, durationHours: 2 }, // clamped [19, 20]
  ]);
  assert.strictEqual(lateLayout.laneCount, 2);
  assert.strictEqual(lateLayout.jobs[0].laneIndex, 0);
  assert.strictEqual(lateLayout.jobs[1].laneIndex, 1);
}
console.log('✓ Clamped grid bounds & lane overlap assignment passed');

console.log('--- ALL TECH DASHBOARD HELPERS UNIT TESTS PASSED SUCCESSFULLY ---');
