const express = require('express');
const router = express.Router();

// AI Campaign Analysis Endpoint - MVP Implementation
router.post('/analyze-campaign', async (req, res) => {
  const { adCopy, campaignGoal, brandColors, suggestedTheme } = req.body;

  if (!adCopy || !campaignGoal) {
    return res.status(400).json({ error: 'Ad copy and campaign goal are required' });
  }

  try {
    // For MVP: Mock AI analysis based on keywords and patterns
    const analysis = await analyzeCampaignContent(adCopy, campaignGoal);
    const recommendations = await generateComponentRecommendations(analysis, campaignGoal);
    
    res.json({
      analysis,
      recommendations,
      brandColors: brandColors || [],
      suggestedTheme: suggestedTheme || 'Modern & Professional'
    });
  } catch (error) {
    console.error('Campaign analysis error:', error);
    res.status(500).json({ 
      error: 'Failed to analyze campaign', 
      details: error.message 
    });
  }
});

async function analyzeCampaignContent(adCopy, campaignGoal) {
  // Simple keyword-based analysis for MVP
  const lowerCopy = adCopy.toLowerCase();
  
  // Extract value proposition
  let valueProp = 'Special offer';
  if (lowerCopy.includes('%') || lowerCopy.includes('percent')) {
    const percentMatch = adCopy.match(/(\d+)%/);
    if (percentMatch) {
      valueProp = `${percentMatch[1]}% discount offer`;
    }
  } else if (lowerCopy.includes('free')) {
    valueProp = 'Free offer';
  } else if (lowerCopy.includes('save') || lowerCopy.includes('saving')) {
    valueProp = 'Cost savings offer';
  } else if (lowerCopy.includes('premium') || lowerCopy.includes('pro')) {
    valueProp = 'Premium product offer';
  }

  // Determine target audience
  let audience = 'General consumers';
  if (lowerCopy.includes('business') || lowerCopy.includes('professional')) {
    audience = 'Business professionals';
  } else if (lowerCopy.includes('small business') || lowerCopy.includes('entrepreneur')) {
    audience = 'Small business owners';
  } else if (lowerCopy.includes('enterprise') || lowerCopy.includes('corporation')) {
    audience = 'Enterprise clients';
  } else if (lowerCopy.includes('startup')) {
    audience = 'Startup founders';
  }

  // Analyze tone
  let tone = 'Professional';
  if (lowerCopy.includes('limited time') || lowerCopy.includes('hurry') || lowerCopy.includes('now')) {
    tone = 'Urgent';
  } else if (lowerCopy.includes('easy') || lowerCopy.includes('simple')) {
    tone = 'Friendly';
  } else if (lowerCopy.includes('exclusive') || lowerCopy.includes('premium')) {
    tone = 'Exclusive';
  }

  // Extract key benefits
  const benefits = [];
  if (lowerCopy.includes('productivity')) benefits.push('Increased productivity');
  if (lowerCopy.includes('save time')) benefits.push('Time savings');
  if (lowerCopy.includes('secure') || lowerCopy.includes('safe')) benefits.push('Security');
  if (lowerCopy.includes('support')) benefits.push('Customer support');
  if (lowerCopy.includes('easy') || lowerCopy.includes('simple')) benefits.push('Ease of use');

  return {
    valueProp,
    audience,
    tone,
    benefits,
    urgency: tone === 'Urgent',
    pricefocused: lowerCopy.includes('%') || lowerCopy.includes('save') || lowerCopy.includes('discount')
  };
}

async function generateComponentRecommendations(analysis, campaignGoal) {
  const recommendations = [];

  // Always recommend a hero section
  if (analysis.urgency && analysis.priceFound) {
    recommendations.push({
      id: 'hero-conversion',
      name: 'Conversion-Focused Hero',
      icon: '🎯',
      reason: `Perfect for ${campaignGoal} campaigns with urgent, price-focused messaging`,
      priority: 1
    });
  } else {
    recommendations.push({
      id: 'hero-conversion',
      name: 'Professional Hero Section',
      icon: '🏢',
      reason: `Clean, professional design ideal for ${analysis.audience.toLowerCase()}`,
      priority: 1
    });
  }

  // Social proof for trust-building
  if (campaignGoal === 'sales' || campaignGoal === 'signups') {
    recommendations.push({
      id: 'social-proof',
      name: 'Customer Testimonials',
      icon: '⭐',
      reason: `Build trust and credibility for ${campaignGoal} conversion`
    });
  }

  // Benefits section for feature-heavy products
  if (analysis.benefits.length > 0) {
    recommendations.push({
      id: 'benefits-list',
      name: 'Key Benefits Section',
      icon: '✅',
      reason: `Highlight your ${analysis.benefits.join(', ').toLowerCase()}`
    });
  }

  // FAQ for complex products
  if (analysis.audience.includes('Business') || analysis.audience.includes('Enterprise')) {
    recommendations.push({
      id: 'faq-section',
      name: 'FAQ Section',
      icon: '❓',
      reason: 'Address common business buyer concerns'
    });
  }

  // Urgency CTA for time-sensitive offers
  if (analysis.urgency) {
    recommendations.push({
      id: 'urgency-cta',
      name: 'Limited Time CTA',
      icon: '⏰',
      reason: 'Capitalize on time-sensitive messaging'
    });
  }

  return recommendations.sort((a, b) => (a.priority || 0) - (b.priority || 0));
}

module.exports = router;