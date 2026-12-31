/* Color themes. The colors themselves live in themes.css.
 * This file loads in the page <head> so the right colors show from the first moment. */
const THEMES = [
  ['midnight', 'Midnight'],
  ['tesla-dark', 'Tesla dark'],
  ['tesla-light', 'Tesla light'],
  ['black', 'Black'],
  ['slate', 'Slate'],
  ['green', 'Green'],
];

function setTheme(id) {
  if (!THEMES.some(([key]) => key === id)) id = 'midnight';
  document.documentElement.dataset.theme = id;
  localStorage.setItem('theme', id);
  document.querySelectorAll('.theme-choice').forEach((b) => b.classList.toggle('on', b.dataset.theme === id));
}
setTheme(localStorage.getItem('theme'));

// Any button with the class "theme-btn" opens the picker. It stays open so you can compare.
document.addEventListener('click', (e) => {
  const panel = document.querySelector('.theme-panel');
  if (e.target.closest('.theme-btn')) { panel ? panel.remove() : openThemePanel(); return; }
  if (!panel) return;
  const choice = e.target.closest('.theme-choice');
  if (choice) setTheme(choice.dataset.theme);
  else if (e.target.closest('.theme-close') || !e.target.closest('.theme-panel')) panel.remove();
});

function openThemePanel() {
  const panel = document.createElement('div');
  panel.className = 'theme-panel';
  panel.innerHTML = '<div class="theme-head">Theme <button class="btn theme-close">Done</button></div><div class="theme-grid"></div>';
  for (const [id, name] of THEMES) {
    const b = document.createElement('button');
    b.className = 'theme-choice';
    b.dataset.theme = id;
    b.innerHTML = `${name}<div class="theme-dots"><i></i><i></i><i></i></div>`;
    panel.querySelector('.theme-grid').appendChild(b);
  }
  document.body.appendChild(panel);
  setTheme(document.documentElement.dataset.theme);
}
