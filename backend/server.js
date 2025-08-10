const express = require('express');
const cors = require('cors');
const puppeteer = require('puppeteer');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

// Import routes
const aiGenerateRouter = require('./routes/ai-generate');
const aiAnalyzeCampaignRouter = require('./routes/ai-analyze-campaign');

// Use routes
app.use('/api', aiGenerateRouter);
app.use('/api', aiAnalyzeCampaignRouter);

// Style scraper endpoint
app.post('/api/scrape-styles', async (req, res) => {
  const { url } = req.body;

  if (!url) {
    return res.status(400).json({ error: 'URL is required' });
  }

  let browser;
  try {
    browser = await puppeteer.launch({ 
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 30000 });

    // Extract styles from the page
    const styles = await page.evaluate(() => {
      const extractedStyles = {
        colors: {
          primary: [],
          backgrounds: [],
          text: [],
          borders: []
        },
        typography: {
          fontFamilies: [],
          fontSizes: [],
          fontWeights: []
        },
        buttons: {
          styles: [],
          colors: [],
          sizes: []
        },
        spacing: {
          margins: [],
          paddings: []
        }
      };

      // Get computed styles for various elements
      const elementsToAnalyze = document.querySelectorAll('*');
      const colorSet = new Set();
      const fontFamilySet = new Set();
      const fontSizeSet = new Set();
      const fontWeightSet = new Set();

      // Analyze all elements
      Array.from(elementsToAnalyze).forEach(element => {
        const styles = window.getComputedStyle(element);
        
        // Extract colors
        const bgColor = styles.backgroundColor;
        const textColor = styles.color;
        const borderColor = styles.borderColor;
        
        if (bgColor && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'transparent') {
          colorSet.add(bgColor);
        }
        if (textColor && textColor !== 'rgba(0, 0, 0, 0)') {
          colorSet.add(textColor);
        }
        if (borderColor && borderColor !== 'rgba(0, 0, 0, 0)' && borderColor !== 'transparent') {
          colorSet.add(borderColor);
        }

        // Extract typography
        const fontFamily = styles.fontFamily;
        const fontSize = styles.fontSize;
        const fontWeight = styles.fontWeight;
        
        if (fontFamily && fontFamily !== 'Times') {
          // Clean up font families and extract Google Fonts
          const cleanedFontFamily = fontFamily.replace(/['"]/g, '').split(',')[0].trim();
          if (cleanedFontFamily && !cleanedFontFamily.includes('serif') && !cleanedFontFamily.includes('sans-serif') && !cleanedFontFamily.includes('monospace')) {
            fontFamilySet.add(cleanedFontFamily);
          }
        }
        if (fontSize && fontSize !== 'medium') fontSizeSet.add(fontSize);
        if (fontWeight && fontWeight !== 'normal') fontWeightSet.add(fontWeight);
      });

      // Convert sets to arrays and categorize colors
      const colors = Array.from(colorSet);
      colors.forEach(color => {
        // Simple heuristic to categorize colors
        const rgb = color.match(/rgb\((\d+), (\d+), (\d+)\)/);
        if (rgb) {
          const [, r, g, b] = rgb.map(Number);
          const brightness = (r * 299 + g * 587 + b * 114) / 1000;
          
          if (brightness < 50) {
            extractedStyles.colors.text.push(color);
          } else if (brightness > 240) {
            extractedStyles.colors.backgrounds.push(color);
          } else {
            extractedStyles.colors.primary.push(color);
          }
        } else {
          extractedStyles.colors.primary.push(color);
        }
      });

      extractedStyles.typography.fontFamilies = Array.from(fontFamilySet).slice(0, 10);
      extractedStyles.typography.fontSizes = Array.from(fontSizeSet).slice(0, 15);
      extractedStyles.typography.fontWeights = Array.from(fontWeightSet);

      // Analyze buttons specifically
      const buttons = document.querySelectorAll('button, input[type="submit"], input[type="button"], .btn, [role="button"]');
      buttons.forEach(button => {
        const buttonStyles = window.getComputedStyle(button);
        const buttonData = {
          backgroundColor: buttonStyles.backgroundColor,
          color: buttonStyles.color,
          padding: buttonStyles.padding,
          borderRadius: buttonStyles.borderRadius,
          fontSize: buttonStyles.fontSize,
          fontWeight: buttonStyles.fontWeight,
          border: buttonStyles.border,
          minHeight: buttonStyles.minHeight,
          minWidth: buttonStyles.minWidth
        };
        extractedStyles.buttons.styles.push(buttonData);
      });

      // Get CSS custom properties (CSS variables)
      const rootStyles = window.getComputedStyle(document.documentElement);
      const cssVariables = {};
      for (let i = 0; i < rootStyles.length; i++) {
        const property = rootStyles[i];
        if (property.startsWith('--')) {
          cssVariables[property] = rootStyles.getPropertyValue(property);
        }
      }

      // Detect Google Fonts from link tags
      const googleFonts = [];
      const linkTags = document.querySelectorAll('link[href*="fonts.googleapis.com"]');
      linkTags.forEach(link => {
        const href = link.getAttribute('href');
        const familyMatch = href.match(/family=([^&:]+)/);
        if (familyMatch) {
          const families = decodeURIComponent(familyMatch[1]).split('|');
          families.forEach(family => {
            const fontName = family.split(':')[0].replace(/\+/g, ' ');
            if (fontName && !googleFonts.includes(fontName)) {
              googleFonts.push(fontName);
            }
          });
        }
      });

      // Check @import rules for Google Fonts
      Array.from(document.styleSheets).forEach(sheet => {
        try {
          Array.from(sheet.cssRules || []).forEach(rule => {
            if (rule.type === CSSRule.IMPORT_RULE && rule.href && rule.href.includes('fonts.googleapis.com')) {
              const familyMatch = rule.href.match(/family=([^&:]+)/);
              if (familyMatch) {
                const families = decodeURIComponent(familyMatch[1]).split('|');
                families.forEach(family => {
                  const fontName = family.split(':')[0].replace(/\+/g, ' ');
                  if (fontName && !googleFonts.includes(fontName)) {
                    googleFonts.push(fontName);
                  }
                });
              }
            }
          });
        } catch (e) {
          // Ignore CORS errors for external stylesheets
        }
      });

      return {
        ...extractedStyles,
        cssVariables,
        googleFonts,
        meta: {
          title: document.title,
          url: window.location.href,
          scrapedAt: new Date().toISOString()
        }
      };
    });

    await browser.close();

    // Popular Google Fonts fallback list
    const popularGoogleFonts = [
      'Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Nunito',
      'Source Sans Pro', 'Raleway', 'Poppins', 'Oswald', 'Merriweather',
      'Playfair Display', 'Lora', 'PT Sans', 'Noto Sans', 'Fira Sans'
    ];

    // Clean and deduplicate the extracted styles
    const cleanedStyles = {
      colors: {
        primary: [...new Set(styles.colors.primary)].slice(0, 8),
        backgrounds: [...new Set(styles.colors.backgrounds)].slice(0, 5),
        text: [...new Set(styles.colors.text)].slice(0, 5),
        borders: [...new Set(styles.colors.borders)].slice(0, 3)
      },
      typography: {
        fontFamilies: styles.typography.fontFamilies.slice(0, 5),
        fontSizes: styles.typography.fontSizes.slice(0, 8),
        fontWeights: styles.typography.fontWeights.slice(0, 5)
      },
      fonts: {
        detected: styles.googleFonts || [],
        popular: popularGoogleFonts,
        fallback: styles.googleFonts && styles.googleFonts.length > 0 ? styles.googleFonts : popularGoogleFonts.slice(0, 6)
      },
      buttons: {
        styles: styles.buttons.styles.slice(0, 5)
      },
      cssVariables: styles.cssVariables,
      meta: styles.meta
    };

    res.json(cleanedStyles);

  } catch (error) {
    if (browser) {
      await browser.close();
    }
    console.error('Scraping error:', error);
    res.status(500).json({ 
      error: 'Failed to scrape styles', 
      details: error.message 
    });
  }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`Style scraper server running on port ${PORT}`);
});