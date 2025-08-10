export interface BusinessContext {
  industry: string;
  goal: 'lead-generation' | 'sales' | 'awareness' | 'conversion';
  audience: 'b2b' | 'b2c' | 'enterprise';
  urgency: 'low' | 'medium' | 'high';
  description: string;
}

export interface ComponentVariant {
  id: string;
  name: string;
  component: string;
  suitableFor: {
    industries: string[];
    goals: string[];
    audiences: string[];
    urgencyLevels: string[];
  };
  features: string[];
  conversionFocus: 'trust' | 'urgency' | 'benefits' | 'social-proof';
}

export const HERO_VARIANTS: ComponentVariant[] = [
  {
    id: 'image-reviews',
    name: 'Image & Reviews Hero',
    component: 'ImageAndReviews',
    suitableFor: {
      industries: ['saas', 'ecommerce', 'services', 'healthcare'],
      goals: ['conversion', 'lead-generation'],
      audiences: ['b2b', 'b2c'],
      urgencyLevels: ['medium', 'high']
    },
    features: ['social-proof', 'visual-appeal', 'trust-signals'],
    conversionFocus: 'social-proof'
  },
  {
    id: 'dark-color-client',
    name: 'Dark & Color Client Hero',
    component: 'DarkAndColorClientSection',
    suitableFor: {
      industries: ['tech', 'agency', 'consulting', 'finance'],
      goals: ['awareness', 'lead-generation'],
      audiences: ['b2b', 'enterprise'],
      urgencyLevels: ['low', 'medium']
    },
    features: ['professional', 'brand-focused', 'client-logos'],
    conversionFocus: 'trust'
  },
  {
    id: 'text-on-image',
    name: 'Text on Image Hero',
    component: 'TextOnImage',
    suitableFor: {
      industries: ['creative', 'portfolio', 'lifestyle', 'real-estate'],
      goals: ['awareness', 'conversion'],
      audiences: ['b2c'],
      urgencyLevels: ['low', 'medium']
    },
    features: ['visual-impact', 'emotional-appeal', 'minimal-text'],
    conversionFocus: 'benefits'
  }
];

export class AIComponentSelector {
  
  static selectBestHero(context: BusinessContext, brandStyles: any): ComponentVariant {
    // Score each variant based on context
    const scores = HERO_VARIANTS.map(variant => ({
      variant,
      score: this.calculateVariantScore(variant, context, brandStyles)
    }));
    
    // Return highest scoring variant
    scores.sort((a, b) => b.score - a.score);
    return scores[0].variant;
  }
  
  private static calculateVariantScore(
    variant: ComponentVariant, 
    context: BusinessContext,
    brandStyles: any
  ): number {
    let score = 0;
    
    // Industry match (30% weight)
    if (variant.suitableFor.industries.includes(context.industry)) {
      score += 30;
    }
    
    // Goal match (25% weight)
    if (variant.suitableFor.goals.includes(context.goal)) {
      score += 25;
    }
    
    // Audience match (20% weight)
    if (variant.suitableFor.audiences.includes(context.audience)) {
      score += 20;
    }
    
    // Urgency match (15% weight)
    if (variant.suitableFor.urgencyLevels.includes(context.urgency)) {
      score += 15;
    }
    
    // Brand style compatibility (10% weight)
    score += this.calculateStyleCompatibility(variant, brandStyles) * 10;
    
    return score;
  }
  
  private static calculateStyleCompatibility(variant: ComponentVariant, brandStyles: any): number {
    // Analyze if brand styles work well with component
    // Consider factors like:
    // - Color contrast ratios
    // - Typography pairing
    // - Brand personality match
    
    let compatibility = 0.5; // baseline
    
    // Example: Dark hero works better with bold, contrasting brands
    if (variant.id === 'dark-color-client' && brandStyles.colors?.primary?.length > 0) {
      compatibility += 0.3;
    }
    
    // Social proof components work better with established brands
    if (variant.conversionFocus === 'social-proof' && brandStyles.meta?.domain?.includes('.com')) {
      compatibility += 0.2;
    }
    
    return Math.min(compatibility, 1.0);
  }
  
  static generateClaudePrompt(context: BusinessContext, brandStyles: any): string {
    return `
You are an expert landing page designer. Based on the following context, recommend the most effective hero section approach:

BUSINESS CONTEXT:
- Industry: ${context.industry}
- Goal: ${context.goal}
- Target Audience: ${context.audience}
- Urgency Level: ${context.urgency}
- Description: ${context.description}

BRAND STYLES EXTRACTED:
- Primary Colors: ${brandStyles.colors?.primary?.slice(0, 3).join(', ') || 'Not detected'}
- Typography: ${brandStyles.typography?.fontFamilies?.[0] || 'Not detected'}
- Brand Feel: ${brandStyles.meta?.title || 'Unknown'}

AVAILABLE HERO COMPONENTS:
${HERO_VARIANTS.map(v => `- ${v.name}: Best for ${v.suitableFor.goals.join('/')}, focuses on ${v.conversionFocus}`).join('\n')}

Please respond with:
1. Recommended component ID
2. Reasoning (2-3 sentences)
3. Specific copy suggestions for headline and subheadline
4. Color palette recommendations that work with their brand

Format as JSON:
{
  "componentId": "...",
  "reasoning": "...",
  "copyRecommendations": {
    "headline": "...",
    "subheadline": "..."
  },
  "colorPalette": {
    "primary": "...",
    "secondary": "...",
    "accent": "..."
  }
}
    `.trim();
  }
}