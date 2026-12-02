'use strict';
/**
 * Схема зала по плану заказчика: 14 столов, 30 мест.
 * Координаты — в системе 922×808 (как в макете Фигмы). Отсюда же схему берёт блок на сайте и админка.
 */
const TABLES = [
  // левый ряд — круглые
  { id: 1, shape: 'round', seats: 3, x: 243, y: 175, r: 51 },
  { id: 2, shape: 'round', seats: 2, x: 243, y: 320, r: 39 },
  { id: 3, shape: 'round', seats: 2, x: 243, y: 452, r: 39 },
  { id: 4, shape: 'round', seats: 2, x: 243, y: 584, r: 39 },
  // второй ряд — квадратные
  { id: 5, shape: 'sq', seats: 2, x: 394, y: 169, s: 69 },
  { id: 6, shape: 'sq', seats: 2, x: 394, y: 309, s: 69 },
  { id: 7, shape: 'sq', seats: 2, x: 394, y: 449, s: 69 },
  { id: 8, shape: 'sq', seats: 2, x: 394, y: 588, s: 69 },
  // третий ряд
  { id: 9, shape: 'round', seats: 3, x: 543, y: 175, r: 51 },
  { id: 10, shape: 'sq', seats: 2, x: 542, y: 309, s: 69 },
  { id: 11, shape: 'sq', seats: 2, x: 542, y: 449, s: 69 },
  { id: 12, shape: 'sq', seats: 2, x: 542, y: 588, s: 69 },
  // правый ряд у стены
  { id: 13, shape: 'round', seats: 2, x: 691, y: 352, r: 38 },
  { id: 14, shape: 'sq', seats: 2, x: 691, y: 496, s: 68 },
];

/** Цены за место по умолчанию (₽) — с плана заказчика. Меняются в админке. */
const DEFAULT_PRICES = { 1: 8500, 2: 8500, 3: 9000, 4: 7500, 5: 8500, 6: 8500, 7: 9000, 8: 8500, 9: 8500, 10: 8500, 11: 9000, 12: 8500, 13: 9000, 14: 7500 };

const HALL = {
  tables: TABLES,
  viewBox: '0 0 922 808',
  mobileViewBox: '170 82 590 715',
  screen: { x: 224, y: 730, w: 473, h: 8, labelY: 772 },
};

const TABLE_BY_ID = new Map(TABLES.map((t) => [t.id, t]));
const SEATS_TOTAL = TABLES.reduce((a, t) => a + t.seats, 0);

module.exports = { TABLES, DEFAULT_PRICES, HALL, TABLE_BY_ID, SEATS_TOTAL };
