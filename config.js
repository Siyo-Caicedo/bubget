// ===== Fill these in during setup (see SETUP.md, step 3 and step 6) =====
// These values are safe to be public: your data is protected by the
// database rules in supabase/schema.sql, not by keeping these secret.
// NEVER put the "service_role" key here.
window.BUBGET_CONFIG = {
  SUPABASE_URL: 'https://YOUR-PROJECT-ID.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR-ANON-PUBLIC-KEY',
  VAPID_PUBLIC_KEY: 'YOUR-VAPID-PUBLIC-KEY', // for weekly notifications (step 6)
  CURRENCY: 'AUD',
  LOCALE: 'en-AU',
};
