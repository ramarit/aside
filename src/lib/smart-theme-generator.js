// src/lib/smart-theme-generator.js
// Intelligently generates complete themes from 1-3 input colors

import chroma from 'chroma-js';

export class SmartThemeGenerator {
  constructor() {
    // Lightness stops for generating scales
    this.lightnessStops = [98, 95, 90, 82, 70, 55, 45, 36, 25, 18, 12, 6];
  }

  /**
   * Main entry point - accepts 1, 2, or 3 colors
   * @param {Object} userColors - { primary, secondary?, accent? }
   * @param {Object} options - { mode: 'light'|'dark', strategy: 'complementary'|'analogous'|'triadic' }
   */
  generateTheme(userColors, options = {}) {
    const {
      primary,
      secondary = null,
      accent = null
    } = userColors;

    const {
      mode = 'light',
      strategy = 'complementary'
    } = options;

    // Validate primary color is provided
    if (!primary) {
      throw new Error('Primary color is required');
    }

    // Generate missing colors based on what was provided
    let finalColors = {
      primary: primary,
      secondary: secondary,
      accent: accent
    };

    // Case 1: Only primary provided - generate both secondary and accent
    if (!secondary && !accent) {
      finalColors = this.generateFromPrimary(primary, strategy);
    }
    // Case 2: Primary + Secondary provided - generate accent
    else if (secondary && !accent) {
      finalColors.accent = this.generateAccentFromPair(primary, secondary);
    }
    // Case 3: Primary + Accent provided - generate secondary
    else if (!secondary && accent) {
      finalColors.secondary = this.generateSecondaryFromPair(primary, accent);
    }
    // Case 4: All three provided - validate and adjust if needed
    else {
      finalColors = this.validateAndAdjustColors(finalColors);
    }

    // Generate complete color scales for each
    const scales = this.generateScales(finalColors, mode);
    
    // Generate neutral scale that harmonizes with primary
    const neutralScale = this.generateNeutralScale(finalColors.primary, mode);
    
    // Combine into final theme
    return this.assembleTheme(scales, neutralScale, finalColors, mode);
  }

  /**
   * Generate secondary and accent from primary only
   */
  generateFromPrimary(primary, strategy = 'complementary') {
    const base = chroma(primary);
    const [h, s, l] = base.hsl();

    let secondary, accent;

    switch (strategy) {
      case 'analogous':
        // Colors next to each other on wheel (harmonious)
        secondary = chroma.hsl((h + 30) % 360, s * 0.9, l * 1.1).hex();
        accent = chroma.hsl((h - 30 + 360) % 360, s * 0.85, l * 0.95).hex();
        break;

      case 'triadic':
        // Colors evenly spaced on wheel (vibrant)
        secondary = chroma.hsl((h + 120) % 360, s, l).hex();
        accent = chroma.hsl((h + 240) % 360, s * 0.9, l * 1.1).hex();
        break;

      case 'split-complementary':
        // Complementary with neighbors (balanced)
        secondary = chroma.hsl((h + 150) % 360, s * 0.95, l).hex();
        accent = chroma.hsl((h + 210) % 360, s * 0.95, l).hex();
        break;

      case 'complementary':
      default:
        // Opposite on wheel + shifted accent (dynamic)
        secondary = chroma.hsl((h + 180) % 360, s * 0.85, l * 1.05).hex();
        accent = chroma.hsl((h + 60) % 360, s * 1.1, l * 0.95).hex();
        break;
    }

    return { primary, secondary, accent };
  }

  /**
   * Generate accent when primary and secondary are provided
   */
  generateAccentFromPair(primary, secondary) {
    const p = chroma(primary);
    const s = chroma(secondary);
    const [ph, ps, pl] = p.hsl();
    const [sh, ss, sl] = s.hsl();

    // Calculate the angle between primary and secondary
    let hueDiff = Math.abs(ph - sh);
    if (hueDiff > 180) hueDiff = 360 - hueDiff;

    let accentHue;

    if (hueDiff < 60) {
      // Primary and secondary are close - place accent opposite
      accentHue = (ph + 180) % 360;
    } else if (hueDiff > 150) {
      // Primary and secondary are opposite - place accent perpendicular
      accentHue = (ph + 90) % 360;
    } else {
      // Primary and secondary are well spaced - find the gap
      const midpoint = (ph + sh) / 2;
      accentHue = (midpoint + 180) % 360;
    }

    // Use average saturation and lightness with slight adjustments
    const accentSat = (ps + ss) / 2 * 1.1;
    const accentLight = (pl + sl) / 2 * 0.95;

    return chroma.hsl(accentHue, accentSat, accentLight).hex();
  }

  /**
   * Generate secondary when primary and accent are provided
   */
  generateSecondaryFromPair(primary, accent) {
    const p = chroma(primary);
    const a = chroma(accent);
    const [ph, ps, pl] = p.hsl();
    const [ah, as, al] = a.hsl();

    // Calculate optimal secondary position
    let hueDiff = Math.abs(ph - ah);
    if (hueDiff > 180) hueDiff = 360 - hueDiff;

    let secondaryHue;

    if (hueDiff > 120) {
      // Primary and accent are far apart - place secondary between them
      secondaryHue = (ph + ah) / 2;
      if (Math.abs(ph - ah) > 180) {
        secondaryHue = (secondaryHue + 180) % 360;
      }
    } else {
      // Primary and accent are close - place secondary opposite to primary
      secondaryHue = (ph + 180) % 360;
    }

    // Slightly muted compared to primary and accent
    const secondarySat = ((ps + as) / 2) * 0.85;
    const secondaryLight = ((pl + al) / 2) * 1.05;

    return chroma.hsl(secondaryHue, secondarySat, secondaryLight).hex();
  }

  /**
   * Validate and adjust user-provided colors for better harmony
   */
  validateAndAdjustColors(colors) {
    const { primary, secondary, accent } = colors;
    
    // Check contrast between colors
    const psContrast = chroma.contrast(primary, secondary);
    const paContrast = chroma.contrast(primary, accent);
    const saContrast = chroma.contrast(secondary, accent);

    // If colors are too similar, adjust them
    const minContrast = 1.5;
    
    if (psContrast < minContrast || paContrast < minContrast || saContrast < minContrast) {
      console.warn('Colors are too similar, adjusting for better contrast...');
      
      // Adjust secondary and accent to be more distinct
      const p = chroma(primary);
      const [ph, ps, pl] = p.hsl();
      
      if (psContrast < minContrast) {
        const s = chroma(secondary);
        const [sh, ss, sl] = s.hsl();
        // Shift hue and adjust lightness
        colors.secondary = chroma.hsl(
          (sh + 30) % 360,
          ss,
          sl > 0.5 ? sl * 0.8 : sl * 1.2
        ).hex();
      }
      
      if (paContrast < minContrast) {
        const a = chroma(accent);
        const [ah, as, al] = a.hsl();
        // Shift hue more dramatically
        colors.accent = chroma.hsl(
          (ah + 60) % 360,
          as * 1.1,
          al > 0.5 ? al * 0.7 : al * 1.3
        ).hex();
      }
    }

    return colors;
  }

  /**
   * Generate color scales for each brand color
   */
  generateScales(colors, mode = 'light') {
    const scales = {};
    const stops = mode === 'dark' ? this.lightnessStops.slice().reverse() : this.lightnessStops;

    ['primary', 'secondary', 'accent'].forEach(colorName => {
      const base = chroma(colors[colorName]);
      const [h, s, l] = base.hsl();
      
      scales[colorName] = {};
      
      stops.forEach((lightness, index) => {
        const step = (index + 1) * 50;
        if (step > 950) return; // Skip 1000+
        
        // Adjust saturation for extreme lightness values
        let adjustedSat = s;
        if (lightness > 90) {
          adjustedSat = s * 0.3;
        } else if (lightness > 80) {
          adjustedSat = s * 0.5;
        } else if (lightness < 20) {
          adjustedSat = s * 0.6;
        } else if (lightness < 10) {
          adjustedSat = s * 0.4;
        }
        
        const color = chroma.hsl(h, adjustedSat, lightness / 100);
        scales[colorName][step] = color.hex();
      });
    });

    return scales;
  }

  /**
   * Generate neutral scale that harmonizes with primary
   */
  generateNeutralScale(primary, mode = 'light') {
    const base = chroma(primary);
    const [h] = base.hsl();
    
    const scale = {};
    const stops = mode === 'dark' ? this.lightnessStops.slice().reverse() : this.lightnessStops;
    
    stops.forEach((lightness, index) => {
      const step = (index + 1) * 50;
      if (step > 950) return;
      
      // Very low saturation, tinted with primary hue
      const saturation = lightness > 90 || lightness < 10 ? 0.02 : 0.05;
      const color = chroma.hsl(h, saturation, lightness / 100);
      scale[step] = color.hex();
    });
    
    return scale;
  }

  /**
   * Assemble final theme object for tw-colors
   */
  assembleTheme(scales, neutralScale, colors, mode) {
    const theme = {};
    
    // Convert all hex values to HSL for Tailwind
    const toHSL = (hex) => {
      const [h, s, l] = chroma(hex).hsl();
      return `${Math.round(h || 0)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
    };

    // Primary colors
    theme['primary'] = toHSL(scales.primary[500]);
    theme['primary-foreground'] = mode === 'light' ? '0 0% 100%' : toHSL(neutralScale[950]);
    theme['primary-hover'] = toHSL(scales.primary[600]);
    theme['primary-light'] = toHSL(scales.primary[100]);
    theme['primary-dark'] = toHSL(scales.primary[900]);
    
    // Secondary colors
    theme['secondary'] = toHSL(scales.secondary[500]);
    theme['secondary-foreground'] = mode === 'light' ? '0 0% 100%' : toHSL(neutralScale[950]);
    theme['secondary-hover'] = toHSL(scales.secondary[600]);
    theme['secondary-light'] = toHSL(scales.secondary[100]);
    theme['secondary-dark'] = toHSL(scales.secondary[900]);
    
    // Accent colors
    theme['accent'] = toHSL(scales.accent[500]);
    theme['accent-foreground'] = mode === 'light' ? '0 0% 100%' : toHSL(neutralScale[950]);
    theme['accent-hover'] = toHSL(scales.accent[600]);
    theme['accent-light'] = toHSL(scales.accent[100]);
    theme['accent-dark'] = toHSL(scales.accent[900]);
    
    // Semantic colors
    theme['success'] = toHSL(this.generateSemanticColor('success', colors.primary));
    theme['warning'] = toHSL(this.generateSemanticColor('warning', colors.primary));
    theme['error'] = toHSL(this.generateSemanticColor('error', colors.primary));
    theme['destructive'] = toHSL(this.generateSemanticColor('error', colors.primary));
    theme['destructive-foreground'] = '0 0% 100%';
    theme['info'] = toHSL(scales.primary[500]);
    
    // Backgrounds and surfaces
    theme['background'] = mode === 'light' ? '0 0% 100%' : toHSL(neutralScale[50]);
    theme['foreground'] = mode === 'light' ? toHSL(neutralScale[950]) : '0 0% 100%';
    theme['card'] = mode === 'light' ? '0 0% 100%' : toHSL(neutralScale[100]);
    theme['card-foreground'] = mode === 'light' ? toHSL(neutralScale[950]) : '0 0% 100%';
    theme['popover'] = mode === 'light' ? '0 0% 100%' : toHSL(neutralScale[100]);
    theme['popover-foreground'] = mode === 'light' ? toHSL(neutralScale[950]) : '0 0% 100%';
    theme['surface'] = toHSL(neutralScale[50]);
    theme['muted'] = toHSL(neutralScale[300]);
    theme['muted-foreground'] = toHSL(neutralScale[600]);
    theme['subtle'] = toHSL(neutralScale[400]);
    
    // Borders and inputs
    theme['border'] = toHSL(neutralScale[200]);
    theme['input'] = toHSL(neutralScale[100]);
    theme['ring'] = toHSL(scales.primary[500]);

    // Include full scales for advanced use
    theme['scales'] = {
      primary: Object.fromEntries(
        Object.entries(scales.primary).map(([k, v]) => [k, toHSL(v)])
      ),
      secondary: Object.fromEntries(
        Object.entries(scales.secondary).map(([k, v]) => [k, toHSL(v)])
      ),
      accent: Object.fromEntries(
        Object.entries(scales.accent).map(([k, v]) => [k, toHSL(v)])
      ),
      neutral: Object.fromEntries(
        Object.entries(neutralScale).map(([k, v]) => [k, toHSL(v)])
      )
    };

    // Return theme with metadata
    return {
      theme,
      colors: colors,
      mode: mode,
      generated: new Date().toISOString()
    };
  }

  /**
   * Generate semantic colors with slight brand influence
   */
  generateSemanticColor(type, primaryHex) {
    const primary = chroma(primaryHex);
    const [brandHue] = primary.hsl();
    
    const semanticHues = {
      success: 142,  // Green
      warning: 38,   // Orange/Amber
      error: 0,      // Red
    };
    
    let hue = semanticHues[type];
    
    // Slightly shift toward brand hue for harmony (10% influence)
    hue = hue + (brandHue - hue) * 0.1;
    
    // Standard saturation and lightness for semantic colors
    const saturation = 0.7;
    const lightness = 0.5;
    
    return chroma.hsl(hue, saturation, lightness).hex();
  }

  /**
   * Export configuration for tailwind.config.js
   */
  exportForTailwind(theme, name = 'custom') {
    const config = `// Add this to your tailwind.config.js in the createThemes plugin:

'${name}': {
${Object.entries(theme.theme)
  .filter(([key]) => key !== 'scales') // Exclude scales from config
  .map(([key, value]) => `  '${key}': '${value}'`)
  .join(',\n')}
}`;

    return config;
  }
}

// Export singleton
export const smartThemeGenerator = new SmartThemeGenerator();

// Example usage:
/*
import { smartThemeGenerator } from './smart-theme-generator';

// Example 1: Only primary color provided
const theme1 = smartThemeGenerator.generateTheme({
  primary: '#5B21B6'
}, {
  strategy: 'complementary' // or 'analogous', 'triadic', 'split-complementary'
});

// Example 2: Primary and secondary provided
const theme2 = smartThemeGenerator.generateTheme({
  primary: '#5B21B6',
  secondary: '#059669'
});

// Example 3: All three colors provided
const theme3 = smartThemeGenerator.generateTheme({
  primary: '#5B21B6',
  secondary: '#059669',
  accent: '#DC2626'
});

// Apply to document
Object.entries(theme1.theme).forEach(([key, value]) => {
  document.documentElement.style.setProperty(`--${key}`, value);
});
*/