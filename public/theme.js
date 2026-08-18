(function () {
  const themeEl = document.getElementById('project-theme');
  const saved = localStorage.getItem('project.theme');
  if (saved !== null) themeEl.value = saved;

  themeEl.addEventListener('input', () => {
    localStorage.setItem('project.theme', themeEl.value);
  });

  window.getProjectTheme = () => themeEl.value.trim();
})();
