export interface BrandPersonality {
  tone: 'professional' | 'playful' | 'luxurious' | 'minimal' | 'bold' | 'trustworthy';
  industry: string;
  targetAudience: 'b2b' | 'b2c' | 'enterprise' | 'startup';
  maturity: 'startup' | 'growth' | 'enterprise';
}

export interface EnhancedBrandStyles {
  colors: {
    primary: string[];
    secondary: string[];
    accent: string[];
    neutral: string[];
  };
  typography: {
    fontFamilies: string[];
    fontWeights: number[];
    fontSizes: string[];
    headingStyle: 'serif' | 'sans-serif' | 'display';
  };
  spacing: {
    tight: boolean;
    generous: boolean;
    rhythm: 'consistent' | 'varied';
  };
  personality: BrandPersonality;
  elements: {
    borderRadius: 'sharp' | 'rounded' | 'pill';
    shadowIntensity: 'none' | 'subtle' | 'prominent';
    animations: 'minimal' | 'moderate' | 'dynamic';
  };
  content: {
    tone: string[];
    keywords: string[];
    ctaStyle: string[];
  };
}

export class BrandAnalyzer {
  
  static async enhancedScrape(url: string): Promise<EnhancedBrandStyles> {
    // This would call your existing scraper and enhance the results
    const basicStyles = await this.callExistingScraper(url);
    
    return {
      colors: this.analyzeColorPalette(basicStyles.colors),
      typography: this.analyzeTypography(basicStyles.typography),
      spacing: this.analyzeSpacing(basicStyles),
      personality: this.inferBrandPersonality(basicStyles, url),
      elements: this.analyzeDesignElements(basicStyles),
      content: await this.analyzeContent(url)
    };
  }
  
  private static analyzeColorPalette(colors: any) {
    // Enhance color analysis to categorize by purpose
    return {
      primary: colors.primary || [],
      secondary: this.identifySecondaryColors(colors),
      accent: this.identifyAccentColors(colors),
      neutral: this.identifyNeutralColors(colors)
    };
  }
  
  private static analyzeTypography(typography: any) {
    const fontFamily = typography.fontFamilies?.[0] || '';
    
    return {
      ...typography,
      headingStyle: this.classifyFontStyle(fontFamily)
    };
  }
  
  private static classifyFontStyle(fontFamily: string): 'serif' | 'sans-serif' | 'display' {
    if (fontFamily.toLowerCase().includes('serif')) return 'serif';
    if (fontFamily.toLowerCase().includes('display') || 
        fontFamily.toLowerCase().includes('script')) return 'display';
    return 'sans-serif';
  }
  
  private static inferBrandPersonality(styles: any, url: string): BrandPersonality {
    const domain = new URL(url).hostname;
    
    // Industry detection logic
    let industry = 'general';
    if (domain.includes('bank') || domain.includes('finance')) industry = 'finance';
    if (domain.includes('health') || domain.includes('medical')) industry = 'healthcare';
    if (domain.includes('tech') || domain.includes('software')) industry = 'tech';
    if (domain.includes('agency') || domain.includes('design')) industry = 'agency';
    
    // Tone inference from visual cues
    let tone: BrandPersonality['tone'] = 'professional';
    
    const primaryColors = styles.colors?.primary || [];
    const hasVibrantColors = primaryColors.some((color: string) => 
      this.isVibrantColor(color)
    );
    
    if (hasVibrantColors) tone = 'playful';
    if (styles.colors?.primary?.includes('rgb(0, 0, 0)')) tone = 'minimal';
    if (domain.includes('luxury') || domain.includes('premium')) tone = 'luxurious';
    
    return {
      tone,
      industry,
      targetAudience: this.inferTargetAudience(domain, tone),
      maturity: this.inferMaturity(domain)
    };
  }
  
  private static isVibrantColor(color: string): boolean {
    // Simple vibrant color detection
    return color.includes('rgb') && 
           (color.includes('255') || color.includes('0,') || color.includes(',0'));
  }
  
  private static inferTargetAudience(domain: string, tone: string): BrandPersonality['targetAudience'] {
    if (domain.includes('enterprise') || tone === 'professional') return 'enterprise';
    if (domain.includes('startup') || tone === 'playful') return 'startup';
    if (domain.includes('business') || domain.includes('b2b')) return 'b2b';
    return 'b2c';
  }
  
  private static inferMaturity(domain: string): BrandPersonality['maturity'] {
    if (domain.includes('enterprise') || domain.includes('corp')) return 'enterprise';
    if (domain.includes('startup') || domain.length > 15) return 'startup';
    return 'growth';
  }
  
  private static analyzeSpacing(styles: any) {
    // Analyze spacing patterns from the scraped styles
    return {
      tight: false, // Would analyze actual spacing values
      generous: true,
      rhythm: 'consistent' as const
    };
  }
  
  private static analyzeDesignElements(styles: any) {
    return {
      borderRadius: 'rounded' as const, // Would analyze from button styles
      shadowIntensity: 'subtle' as const,
      animations: 'minimal' as const
    };
  }
  
  private static async analyzeContent(url: string) {
    // This would extract and analyze text content
    return {
      tone: ['professional', 'friendly'],
      keywords: ['solution', 'business', 'growth'],
      ctaStyle: ['Get Started', 'Learn More', 'Try Free']
    };
  }
  
  private static async callExistingScraper(url: string) {
    // Call your existing scraper endpoint
    const response = await fetch('http://localhost:3001/api/scrape-styles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    return response.json();
  }
  
  private static identifySecondaryColors(colors: any): string[] {
    // Logic to identify secondary brand colors
    return colors.backgrounds?.filter((c: string) => c !== 'rgb(255, 255, 255)') || [];
  }
  
  private static identifyAccentColors(colors: any): string[] {
    // Logic to identify accent colors
    return colors.borders || [];
  }
  
  private static identifyNeutralColors(colors: any): string[] {
    // Logic to identify neutral colors
    return colors.text || [];
  }
}