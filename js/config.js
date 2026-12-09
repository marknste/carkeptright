// Public settings. These two Supabase values are safe to be public: the database's
// security rules decide what each signed-in person can see.
export const SUPABASE_URL = 'REPLACE_SUPABASE_URL';
export const SUPABASE_ANON_KEY = 'REPLACE_SUPABASE_ANON_KEY';
export const APP_NAME = 'Car History Book';
export const APP_VERSION = '1.0.0';

export const PLANS = {
  free: { name: 'Free', vehicles: 1 },
  plus: { name: 'Plus', vehicles: 5, month: '$3.99', year: '$29.99' },
  business: { name: 'Business', vehicles: 25, month: '$12.99', year: '$119' },
};
