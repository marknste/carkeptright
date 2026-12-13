// Public settings. These two Supabase values are safe to be public: the database's
// security rules decide what each signed-in person can see.
export const SUPABASE_URL = 'https://komsoefxrkattxswchnk.supabase.co';
export const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtvbXNvZWZ4cmthdHR4c3djaG5rIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3ODIyNjksImV4cCI6MjExMjM1ODI2OX0.jbMEL1vjWcV9ADutl4uD2VHdY_bI2wVp-S_0sYHM8B8';
export const APP_NAME = 'CarKeptRight';
export const APP_VERSION = '2.0.0';

export const PLANS = {
  free: { name: 'Free', vehicles: 1 },
  plus: { name: 'Premium', vehicles: 5, month: '$3.99', year: '$29.99' },
  business: { name: 'Business', vehicles: 25, month: '$12.99', year: '$119' },
};
