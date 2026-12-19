export const DEFAULT_CONTACT_EMAIL = 'contact@applh.com';
export const PUBLISHED_DOMAIN = 'applh.com';

export const CONTACT_TOPICS = [
  { id: 'studio', label: 'General Studio Inquiry (applh.com)' },
  { id: 'fraise', label: 'fraise.ai.studio — Applied AI Products' },
  { id: 'formations', label: 'formations.ai.studio — AI Training & Workshops' },
  { id: 'partnership', label: 'Venture Co-Building & Partnerships' },
] as const;

export type ContactTopicId = (typeof CONTACT_TOPICS)[number]['id'];
