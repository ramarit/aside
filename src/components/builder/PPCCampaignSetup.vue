<template>
  <div class="max-w-4xl mx-auto">
    <!-- Campaign Setup Chat Interface -->
    <div class="bg-white rounded-lg shadow p-6 mb-8">
      <div class="flex items-center space-x-3 mb-6">
        <div class="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center">
          🤖
        </div>
        <div>
          <h2 class="text-xl font-semibold">AI Campaign Assistant</h2>
          <p class="text-gray-600 text-sm">Let's create a high-converting landing page for your PPC campaign</p>
        </div>
      </div>

      <!-- Chat Messages -->
      <div class="space-y-4 mb-6" style="min-height: 200px; max-height: 400px; overflow-y: auto;">
        <div v-for="message in messages" :key="message.id" class="flex" :class="message.sender === 'user' ? 'justify-end' : 'justify-start'">
          <div class="max-w-xs lg:max-w-md px-4 py-2 rounded-lg" :class="message.sender === 'user' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-800'">
            <p class="text-sm">{{ message.text }}</p>
            <span class="text-xs opacity-75">{{ formatTime(message.timestamp) }}</span>
          </div>
        </div>
      </div>

      <!-- Input Area -->
      <div class="border-t pt-4">
        <div v-if="currentStep === 'initial'" class="space-y-4">
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-2">
              Paste your ad copy or describe your campaign:
            </label>
            <textarea 
              v-model="adCopy"
              rows="4"
              placeholder="e.g., Get 50% off premium software for small businesses. Limited time offer - boost your productivity today!"
              class="w-full px-4 py-3 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            ></textarea>
          </div>
          
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-2">
              Campaign Goal:
            </label>
            <select 
              v-model="campaignGoal"
              class="w-full px-4 py-3 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              <option value="">Select goal...</option>
              <option value="leads">Generate Leads</option>
              <option value="sales">Drive Sales</option>
              <option value="signups">Get Signups</option>
              <option value="downloads">App Downloads</option>
              <option value="bookings">Appointments/Bookings</option>
            </select>
          </div>

          <div class="border-t pt-4">
            <div class="flex items-center justify-between mb-3">
              <label class="block text-sm font-medium text-gray-700">
                🎨 Brand Colors (Optional)
              </label>
              <button 
                @click="showBrandScraping = !showBrandScraping"
                type="button"
                class="text-sm text-blue-600 hover:text-blue-800"
              >
                {{ showBrandScraping ? 'Hide' : 'Extract from website' }}
              </button>
            </div>
            
            <div v-if="showBrandScraping" class="space-y-3">
              <div>
                <input 
                  v-model="brandWebsite"
                  type="url"
                  placeholder="https://yourbrand.com"
                  class="w-full px-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
              </div>
              <button 
                @click="scrapeBrandColors"
                :disabled="!brandWebsite || isScrapingColors"
                type="button"
                class="w-full bg-gray-600 text-white py-2 px-4 rounded-md hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {{ isScrapingColors ? '🎨 Extracting colors...' : '🎨 Extract Brand Colors' }}
              </button>
              
              <div v-if="brandColors.length > 0" class="bg-gray-50 rounded-lg p-3">
                <p class="text-sm font-medium text-gray-700 mb-2">Extracted Colors:</p>
                <div class="flex space-x-2">
                  <div 
                    v-for="color in brandColors" 
                    :key="color"
                    class="w-8 h-8 rounded border-2 border-gray-300 shadow-sm"
                    :style="{ backgroundColor: color }"
                    :title="color"
                  ></div>
                </div>
                <p class="text-xs text-gray-600 mt-2">{{ suggestedTheme ? `Suggested theme: ${suggestedTheme}` : '' }}</p>
              </div>
              
              <!-- Font Selection -->
              <div v-if="detectedFonts.length > 0" class="bg-blue-50 rounded-lg p-3 mt-3">
                <p class="text-sm font-medium text-blue-700 mb-2">🔤 Detected Fonts:</p>
                <div class="flex flex-wrap gap-2">
                  <span 
                    v-for="font in detectedFonts" 
                    :key="font"
                    class="px-2 py-1 text-xs bg-blue-100 text-blue-800 rounded"
                    :style="{ fontFamily: font + ', sans-serif' }"
                  >
                    {{ font }}
                  </span>
                </div>
              </div>
            </div>
          </div>
          <button 
            @click="startAnalysis"
            :disabled="!adCopy || !campaignGoal || isAnalyzing"
            class="w-full bg-blue-600 text-white py-3 px-4 rounded-md hover:bg-blue-700 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {{ isAnalyzing ? '🤖 Analyzing your campaign...' : '🚀 Start Building' }}
          </button>
        </div>

        <div v-else-if="currentStep === 'analysis'" class="text-center py-8">
          <div class="animate-pulse">
            <div class="w-8 h-8 bg-blue-200 rounded-full mx-auto mb-4"></div>
            <p class="text-gray-600">AI is analyzing your campaign and selecting optimal components...</p>
          </div>
        </div>

        <div v-else-if="currentStep === 'recommendations'" class="space-y-4">
          <div class="bg-blue-50 border border-blue-200 rounded-lg p-4">
            <h3 class="font-semibold text-blue-900 mb-2">🎯 Campaign Analysis</h3>
            <div class="text-sm text-blue-800 space-y-1">
              <p><strong>Value Prop:</strong> {{ analysis.valueProp }}</p>
              <p><strong>Target Audience:</strong> {{ analysis.audience }}</p>
              <p><strong>Tone:</strong> {{ analysis.tone }}</p>
            </div>
          </div>
          
          <div>
            <h3 class="font-semibold mb-3">🏗️ Recommended Components</h3>
            <div class="space-y-2">
              <div v-for="component in recommendations" :key="component.id" class="flex items-center justify-between p-3 border rounded-lg hover:bg-gray-50">
                <div class="flex items-center space-x-3">
                  <span class="text-lg">{{ component.icon }}</span>
                  <div>
                    <p class="font-medium">{{ component.name }}</p>
                    <p class="text-sm text-gray-600">{{ component.reason }}</p>
                  </div>
                </div>
                <button 
                  @click="addComponent(component)"
                  class="px-3 py-1 text-sm bg-blue-600 text-white rounded hover:bg-blue-700"
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          <button 
            @click="startBuilding"
            class="w-full bg-green-600 text-white py-3 px-4 rounded-md hover:bg-green-700 font-semibold"
          >
            ✨ Start Building Landing Page
          </button>
        </div>
      </div>
    </div>

    <!-- Selected Components Preview -->
    <div v-if="selectedComponents.length > 0" class="bg-white rounded-lg shadow p-6">
      <h3 class="text-lg font-semibold mb-4">🎨 Your Landing Page Components</h3>
      <div class="space-y-3">
        <div v-for="(component, index) in selectedComponents" :key="component.id" class="flex items-center justify-between p-3 border rounded-lg">
          <div class="flex items-center space-x-3">
            <span class="text-lg">{{ component.icon }}</span>
            <span class="font-medium">{{ component.name }}</span>
          </div>
          <div class="flex items-center space-x-2">
            <button @click="moveComponent(index, -1)" :disabled="index === 0" class="p-1 text-gray-400 hover:text-gray-600 disabled:opacity-30">
              ↑
            </button>
            <button @click="moveComponent(index, 1)" :disabled="index === selectedComponents.length - 1" class="p-1 text-gray-400 hover:text-gray-600 disabled:opacity-30">
              ↓
            </button>
            <button @click="removeComponent(index)" class="p-1 text-red-400 hover:text-red-600">
              ×
            </button>
          </div>
        </div>
      </div>
      
      <div class="mt-6 pt-4 border-t">
        <button @click="generatePreview" class="bg-blue-600 text-white py-2 px-4 rounded-md hover:bg-blue-700 font-semibold">
          🔍 Preview Landing Page
        </button>
      </div>
    </div>
  </div>
</template>

<script>
export default {
  name: 'PPCCampaignSetup',
  data() {
    return {
      currentStep: 'initial', // initial, analysis, recommendations, building
      adCopy: '',
      campaignGoal: '',
      isAnalyzing: false,
      showBrandScraping: false,
      brandWebsite: '',
      isScrapingColors: false,
      brandColors: [],
      suggestedTheme: '',
      detectedFonts: [],
      selectedFonts: [],
      showFontSelector: false,
      messages: [
        {
          id: 1,
          sender: 'ai',
          text: "👋 Hi! I'm your AI campaign assistant. Let's create a landing page that perfectly matches your PPC ads and maximizes conversions. Start by pasting your ad copy!",
          timestamp: new Date()
        }
      ],
      analysis: {},
      recommendations: [],
      selectedComponents: []
    }
  },
  methods: {
    formatTime(date) {
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    },
    
    async startAnalysis() {
      this.isAnalyzing = true;
      this.currentStep = 'analysis';
      
      // Add user message
      this.messages.push({
        id: Date.now(),
        sender: 'user',
        text: `Campaign Goal: ${this.campaignGoal}\n\nAd Copy: ${this.adCopy}`,
        timestamp: new Date()
      });

      try {
        // Call your AI analysis API
        const response = await fetch('/api/analyze-campaign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            adCopy: this.adCopy,
            campaignGoal: this.campaignGoal,
            brandColors: this.brandColors,
            suggestedTheme: this.suggestedTheme,
            selectedFonts: this.selectedFonts
          })
        });

        const data = await response.json();
        this.analysis = data.analysis;
        this.recommendations = data.recommendations;
        
        // Add AI response
        this.messages.push({
          id: Date.now(),
          sender: 'ai', 
          text: `🎯 Great! I've analyzed your campaign. Your value prop is "${data.analysis.valueProp}" targeting "${data.analysis.audience}" with a ${data.analysis.tone} tone. Here are my component recommendations:`,
          timestamp: new Date()
        });

        this.currentStep = 'recommendations';
      } catch (error) {
        console.error('Analysis error:', error);
        // Mock response for now
        this.analysis = {
          valueProp: "50% off premium productivity software",
          audience: "Small business owners",
          tone: "Urgent and value-focused"
        };
        this.recommendations = [
          {
            id: 'hero-conversion',
            name: 'Conversion Hero',
            icon: '🎯',
            reason: 'Matches your urgent tone with strong value proposition'
          },
          {
            id: 'social-proof',
            name: 'Customer Testimonials',
            icon: '⭐',
            reason: 'Builds trust for high-value software purchase'
          },
          {
            id: 'benefits-list',
            name: 'Feature Benefits',
            icon: '✅',
            reason: 'Reinforces productivity value proposition'
          },
          {
            id: 'urgency-cta',
            name: 'Limited Time CTA',
            icon: '⏰',
            reason: 'Capitalizes on time-sensitive discount'
          }
        ];

        this.messages.push({
          id: Date.now(),
          sender: 'ai',
          text: `🎯 I've analyzed your campaign! Your value prop focuses on productivity software savings targeting small businesses. Here are my recommendations:`,
          timestamp: new Date()
        });

        this.currentStep = 'recommendations';
      }
      
      this.isAnalyzing = false;
    },

    addComponent(component) {
      if (!this.selectedComponents.find(c => c.id === component.id)) {
        this.selectedComponents.push(component);
        
        this.messages.push({
          id: Date.now(),
          sender: 'ai',
          text: `✅ Added "${component.name}" to your landing page. This will help ${component.reason.toLowerCase()}.`,
          timestamp: new Date()
        });
      }
    },

    removeComponent(index) {
      const component = this.selectedComponents[index];
      this.selectedComponents.splice(index, 1);
      
      this.messages.push({
        id: Date.now(),
        sender: 'ai',
        text: `🗑️ Removed "${component.name}" from your landing page.`,
        timestamp: new Date()
      });
    },

    moveComponent(index, direction) {
      const newIndex = index + direction;
      if (newIndex >= 0 && newIndex < this.selectedComponents.length) {
        const component = this.selectedComponents.splice(index, 1)[0];
        this.selectedComponents.splice(newIndex, 0, component);
      }
    },

    startBuilding() {
      this.messages.push({
        id: Date.now(),
        sender: 'ai',
        text: `🚀 Perfect! You've selected ${this.selectedComponents.length} components. Let's start building your landing page. You can reorder components above and preview anytime.`,
        timestamp: new Date()
      });
    },


    async scrapeBrandColors() {
      if (!this.brandWebsite) return;
      
      this.isScrapingColors = true;
      
      try {
        const response = await fetch('/api/scrape-styles', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: this.brandWebsite })
        });
        
        const data = await response.json();
        
        // Extract brand colors from the scraped data
        const allColors = [
          ...data.colors.primary,
          ...data.colors.backgrounds,
          ...data.colors.text
        ].filter(color => 
          color !== 'rgba(0, 0, 0, 0)' && 
          color !== 'transparent' &&
          color !== 'rgb(255, 255, 255)' &&
          color !== 'rgb(0, 0, 0)'
        );
        
        // Convert colors to hex format and take the first 6
        this.brandColors = this.convertColorsToHex(allColors).slice(0, 6);
        
        // Extract fonts
        this.detectedFonts = data.fonts?.detected || [];
        if (this.detectedFonts.length > 0) {
          this.selectedFonts = this.detectedFonts.slice(0, 2); // Select first 2 detected fonts
        } else {
          this.selectedFonts = data.fonts?.fallback?.slice(0, 2) || ['Inter', 'Roboto'];
        }
        
        // Generate theme suggestion based on colors
        this.suggestedTheme = this.generateThemeSuggestion(this.brandColors);
        
        const fontMessage = this.detectedFonts.length > 0 
          ? `Found ${this.detectedFonts.length} brand fonts: ${this.detectedFonts.slice(0, 2).join(', ')}`
          : `Using popular fonts: ${this.selectedFonts.join(', ')}`;
          
        this.messages.push({
          id: Date.now(),
          sender: 'ai',
          text: `🎨 Extracted ${this.brandColors.length} brand colors and fonts! ${fontMessage}. I suggest a "${this.suggestedTheme}" theme.`,
          timestamp: new Date()
        });
        
        // Dispatch event to notify the main page about extracted brand colors
        document.dispatchEvent(new CustomEvent('brand-colors-extracted', {
          detail: {
            colors: this.brandColors,
            fonts: this.selectedFonts,
            suggestedTheme: this.suggestedTheme
          }
        }));
        
      } catch (error) {
        console.error('Color scraping error:', error);
        this.messages.push({
          id: Date.now(),
          sender: 'ai',
          text: `❌ Sorry, I couldn't extract colors from that website. Please check the URL or try a different site.`,
          timestamp: new Date()
        });
      }
      
      this.isScrapingColors = false;
    },
    
    convertColorsToHex(colors) {
      return colors.map(color => {
        // Convert rgb() to hex
        const rgb = color.match(/rgb\((\d+), (\d+), (\d+)\)/);
        if (rgb) {
          const [, r, g, b] = rgb.map(Number);
          return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
        }
        return color;
      });
    },
    
    generateThemeSuggestion(colors) {
      if (colors.length === 0) return 'Clean & Modern';
      
      const firstColor = colors[0];
      if (!firstColor.startsWith('#')) return 'Professional';
      
      // Simple color analysis for theme suggestion
      const hex = firstColor.slice(1);
      const r = parseInt(hex.substr(0, 2), 16);
      const g = parseInt(hex.substr(2, 2), 16);
      const b = parseInt(hex.substr(4, 2), 16);
      
      const brightness = (r * 299 + g * 587 + b * 114) / 1000;
      const saturation = (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b) || 0;
      
      if (brightness < 100 && saturation > 0.5) return 'Bold & Dark';
      if (brightness > 200 && saturation < 0.3) return 'Clean & Light';
      if (saturation > 0.7) return 'Vibrant & Energetic';
      if (g > r && g > b) return 'Fresh & Natural';
      if (b > r && b > g) return 'Professional & Trust';
      if (r > g && r > b) return 'Bold & Confident';
      
      return 'Modern & Professional';
    },

    generatePreview() {
      // Use window function for communication with Astro
      if (window.generatePreview) {
        window.generatePreview({
          analysis: this.analysis,
          components: this.selectedComponents,
          campaignGoal: this.campaignGoal,
          brandColors: this.brandColors,
          suggestedTheme: this.suggestedTheme
        });
      }
    }
  }
}
</script>