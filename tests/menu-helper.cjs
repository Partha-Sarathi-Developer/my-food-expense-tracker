// The menu is a side drawer: open it before using an item.
async function clickMenu(p, id) {
  if (!(await p.locator('#mainMenu.open').count())) await p.click('#menuButton');
  await p.click('a.menu-link[href="#' + id + '"]');
}
// Is the item offered to this person (whether or not the drawer is open)?
const menuHas = (p, id) => p.evaluate(i => { const a = document.querySelector('a.menu-link[href="#' + i + '"]'); return !!a && !a.parentElement.hidden; }, id);
module.exports = { clickMenu, menuHas };
