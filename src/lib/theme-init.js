// /src/lib/theme-init.js
// This script prevents FOUC and initializes theme system

(function() {
  // Default theme configuration
  const defaultTheme = 'modern';
  const defaultVars = {
    '--primary': '217 91% 60%',
    '--primary-foreground': '0 0% 100%',
    '--secondary': '215 20.2% 65.1%',
    '--secondary-foreground': '0 0% 100%',
    '--accent': '217 91% 60%',
    '--accent-foreground': '0 0% 100%',
    '--background': '0 0% 100%',
    '--foreground': '224 71% 4%',
    '--card': '0 0% 100%',
    '--card-foreground': '224 71% 4%',
    '--popover': '0 0% 100%',
    '--popover-foreground': '224 71% 4%',
    '--muted': '220 14.3% 95.9%',
    '--muted-foreground': '220 8.9% 46.1%',
    '--destructive': '0 84.2% 60.2%',
    '--destructive-foreground': '0 0% 100%',
    '--border': '220 13% 91%',
    '--input': '220 13% 91%',
    '--ring': '217 91% 60%',
    '--radius': '0.5rem'
  };

  // Check URL params first
  const urlParams = new URLSearchParams(window.location.search);
  const urlTheme = urlParams.get('theme');
  
  // Check localStorage for saved theme
  const savedTheme = localStorage.getItem('selected-theme');
  const customTheme = localStorage.getItem('custom-theme');
  
  // Apply theme in priority order
  if (customTheme) {
    try {
      // Apply custom theme colors
      const colors = JSON.parse(customTheme);
      Object.entries(colors).forEach(([key, value]) => {
        document.documentElement.style.setProperty(key, value);
      });
      console.log('Applied custom theme from localStorage');
    } catch (e) {
      console.error('Failed to parse custom theme:', e);
      // Fall back to defaults
      applyDefaultTheme();
    }
  } else if (urlTheme || savedTheme) {
    // For now, just mark that a theme was selected
    // The full theme-manager.js will handle the actual theme application
    const themeToUse = urlTheme || savedTheme;
    document.documentElement.setAttribute('data-theme', themeToUse);
    
    // If no saved theme but URL has one, save it
    if (urlTheme && !savedTheme) {
      localStorage.setItem('selected-theme', urlTheme);
    }
    
    // Apply default vars for now (theme-manager will override if loaded)
    applyDefaultTheme();
    console.log('Theme marked as:', themeToUse);
  } else {
    // First visit - apply defaults and save
    applyDefaultTheme();
    localStorage.setItem('selected-theme', defaultTheme);
    document.documentElement.setAttribute('data-theme', defaultTheme);
    console.log('Initialized with default theme:', defaultTheme);
  }

  function applyDefaultTheme() {
    Object.entries(defaultVars).forEach(([key, value]) => {
      document.documentElement.style.setProperty(key, value);
    });
  }

  // Also add theme class if needed (for tw-colors or other systems)
  const finalTheme = urlTheme || savedTheme || defaultTheme;
  if (finalTheme) {
    document.documentElement.classList.add(finalTheme);
  }
})();