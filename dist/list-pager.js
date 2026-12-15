import {albumPage as listPage} from './album-pages.js';

// Only the visible rows are paged. Filtering and actions always use the full collection.
export function createListPager(target, label, refresh) {
  const controls = document.createElement('nav');
  controls.className = 'list-pager';
  controls.setAttribute('aria-label', label + '分页');
  controls.hidden = true;
  controls.innerHTML = `
    <button type="button" class="outline-button">上一页</button>
    <select aria-label="${label}页码"></select>
    <button type="button" class="outline-button">下一页</button>`;
  const [previous, select, next] = controls.children;
  target.before(controls);
  const footer = controls.cloneNode(true);
  footer.querySelector('select').remove();
  const [back, forward] = footer.children;
  target.after(footer);
  let index = 0;
  let filter;

  function goTo(page, fromFooter = false) {
    index = page;
    refresh();
    if (fromFooter || previous.disabled || next.disabled) select.focus({preventScroll:true});
    controls.scrollIntoView({block:fromFooter?'center':'nearest'});
  }
  previous.addEventListener('click', () => goTo(index - 1));
  next.addEventListener('click', () => goTo(index + 1));
  back.addEventListener('click', () => goTo(index - 1, true));
  forward.addEventListener('click', () => goTo(index + 1, true));
  select.addEventListener('change', () => goTo(select.selectedIndex));

  return {
    reset() {
      const changed = index !== 0;
      index = 0;
      return changed;
    },
    items(matches, currentFilter) {
      if (filter !== currentFilter) index = 0;
      filter = currentFilter;
      const {items, page, last} = listPage(matches, index);
      index = page;
      controls.hidden = footer.hidden = !last;
      if (last) {
        if (select.options.length !== last + 1) {
          const options = Array.from({length:last + 1}, (_, i) => new Option('第 ' + (i + 1) + ' / ' + (last + 1) + ' 页'));
          select.replaceChildren(...options);
        }
        select.selectedIndex = page;
        previous.disabled = back.disabled = page === 0;
        next.disabled = forward.disabled = page === last;
      }
      return items;
    }
  };
}
