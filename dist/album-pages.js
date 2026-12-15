export const pageSize = 25;

export function albumPage(items, requestedPage) {
  const last = Math.max(0, Math.ceil(items.length / pageSize) - 1);
  const page = Math.max(0, Math.min(last, requestedPage));
  const offset = page * pageSize;
  return {items: items.slice(offset, offset + pageSize), page, last, offset};
}

export function trackPage(index) { return Math.floor(index / pageSize); }

export function albumPager(list, {page, last}, label) {
  if (!last) return '';
  const button = (step, text) => '<button type="button" class="outline-button" data-album-list="' + list +
    '" data-step="' + step + '" aria-label="' + label + text + '" ' +
    ((step < 0 ? page === 0 : page === last) ? 'disabled' : '') + '>' + text + '</button>';
  return '<nav class="album-pages" aria-label="' + label + '分页">' + button(-1, '上一页') +
    '<span aria-live="polite">' + (page + 1) + ' / ' + (last + 1) + '</span>' + button(1, '下一页') + '</nav>';
}
