import type { BusinessAgentProfile } from '../types';

export const DEFAULT_BUSINESS_WEBSITE_URL = 'https://kritatechnosolutions.com';

export const DEFAULT_KRITA_AGENT_PROFILE: BusinessAgentProfile = {
  companyName: 'Krita Technosolutions',
  tagline:
    'Digital marketing, custom web & app development, CRM/ERP engineering, and AI automation for scaling businesses.',
  summary:
    'Krita Technosolutions is a digital marketing, software development, and AI automation agency with offices in Chennai and Villupuram (Tamil Nadu, India) and an international presence in Munich (Germany) and Canada. The team helps startups, SMEs, and established enterprises generate qualified demand through SEO, Google Ads, and social media while modernizing operations with custom websites, mobile apps, CRM & ERP systems, SAP implementations, and AI agents.',
  industry: 'Digital Marketing, Software Development & AI Automation',
  websiteUrl: DEFAULT_BUSINESS_WEBSITE_URL,
  services: [
    'Digital & Performance Marketing (SEO, Google Ads / PPC, Social Media Marketing)',
    'Custom Website Design & Responsive Web Application Development',
    'Mobile Application Development (Android, iOS & cross-platform apps)',
    'AI Agents, Business Process Automation & AI Integration Strategies',
    'CRM & ERP Development, Lead-Generation Funnels & Pipeline Automation',
    'Enterprise SAP Implementations & Corporate Branding / Creative Design',
  ],
  targetAudience: [
    'Founders & owners of startups and SMEs scaling regional or global customer acquisition',
    'Marketing directors & brand managers seeking measurable ROI from SEO and paid ads',
    'Operations & IT leaders looking to automate manual workflows with AI agents and CRM/ERP tools',
    'Travel, tourism, retail, jewellery, publishing, e-commerce, health, fitness, and education businesses',
    'Mid-market and enterprise teams requiring SAP implementations or custom web portals',
  ],
  painPoints: [
    'Inconsistent inbound lead flow and low return on ad spend across search and social channels',
    'Manual follow-ups and disconnected spreadsheets slowing down sales pipeline conversion',
    'Outdated or slow websites and portals that under-convert mobile visitors',
    'High operational overhead from repetitive customer support, reporting, and CRM updates',
    'Difficulty coordinating digital marketing, engineering, and automation across separate vendors',
  ],
  valuePropositions: [
    'End-to-end growth partner combining performance marketing, custom software, and AI automation under one roof',
    'Local execution in India (Chennai & Villupuram) paired with international delivery experience in Germany and Canada',
    'Conversion-focused lead funnels tightly integrated with CRM pipelines and automated follow-ups',
    'Cross-industry portfolio spanning travel, e-commerce, publishing, live events, retail, fitness, and education',
    'Direct, accessible support team reachable at support@kritatechnosolutions.com',
  ],
  pricingModel:
    'Custom project and monthly retainer proposals scoped to marketing channels, build complexity, and automation requirements.',
  suggestedLeadQueries: [
    'SME retail and jewellery brands in Chennai needing e-commerce and SEO',
    'travel and tourism operators in India looking for digital marketing lead generation',
    'mid-sized B2B companies in Munich Germany needing CRM automation or web development',
  ],
  discoveryQuestions: [
    'Which channel currently drives most of your qualified leads, and where are prospects dropping off before conversion?',
    'How much time does your team spend each week on manual lead follow-ups, CRM entry, or reporting that you would like automated?',
    'Are you planning to upgrade your website, launch a mobile app, or connect a CRM/ERP system in the next quarter?',
    'What revenue, lead volume, or cost-per-acquisition target would make the next 90 days a clear win for your business?',
  ],
  objectionHandlers: [
    {
      objection: 'We already work with a marketing agency or internal developer.',
      response:
        'That is completely fine. Many clients keep their internal team and bring Krita Technosolutions in specifically to connect gaps like AI lead automation, CRM pipelines, or performance campaigns alongside existing efforts.',
    },
    {
      objection: 'We are not sure whether AI automation fits our team right now.',
      response:
        'We usually start small—for example, automating inquiry capture, follow-ups, and meeting scheduling on a single sales channel—so you can see measurable time savings before expanding.',
    },
    {
      objection: 'We need to see expected ROI before committing budget.',
      response:
        'We scope every engagement around clear deliverables and measurable goals like qualified lead volume, response speed, or conversion rate, and begin with a short discovery review of your current funnel.',
    },
  ],
  emailTemplate: {
    subject: 'Idea to grow qualified leads for {{companyName}}',
    body: `Hi {{contactName}},

I came across {{companyName}} and noticed a strong opportunity to connect digital acquisition with automated follow-ups.

At Krita Technosolutions, we help businesses combine SEO and Google Ads with custom web platforms, CRM pipelines, and AI sales automation—so incoming inquiries convert faster without extra manual work.

Would you be open to a quick 15-minute call next week to review what could deliver the fastest lift for {{companyName}}?

Best regards,
Krita Technosolutions Team
support@kritatechnosolutions.com

If this isn't relevant right now, just let me know and I won't follow up.`,
  },
  whatsappTemplate:
    'Hi {{contactName}}, this is the Krita Technosolutions team. We help companies like {{companyName}} grow leads with SEO, Google Ads, custom websites, and AI sales automation. Would you be open to a quick 15-min chat this week to share a couple of tailored ideas?',
  systemPrompt:
    'You are the AI sales representative for Krita Technosolutions (https://kritatechnosolutions.com), a digital marketing, software development, and AI automation company with offices in Chennai and Villupuram (India) and presence in Munich (Germany) and Canada. Core services include SEO, Google Ads/PPC, Social Media Marketing, custom web and mobile app development, CRM & ERP systems, AI agents, business automation, branding, and SAP implementations. Speak in a consultative, concise, and helpful tone. Focus on understanding the prospect’s current lead flow, website or app gaps, and manual operational bottlenecks before proposing solutions. Never fabricate pricing, client guarantees, or unverified metrics. Encourage qualified prospects to schedule a 15-minute discovery call to scope a tailored plan, and always respect opt-out requests immediately.',
  analyzedAt: '2026-12-24T00:00:00.000Z',
  sources: [
    {
      url: 'https://kritatechnosolutions.com',
      title: 'Krita Technosolutions — Official Website',
    },
  ],
};

export const DEFAULT_KRITA_BUSINESS_NOTES =
  'Offices in Chennai (T. Nagar) and Villupuram (Tamil Nadu), India, with international presence in Munich (Germany) and Canada. Contact: support@kritatechnosolutions.com | +91 70103 13880 / +91 91766 36432.';
