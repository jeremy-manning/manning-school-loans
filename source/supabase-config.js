/* ============================================================================
   SUPABASE CONFIGURATION — the only file you edit to point this page at a
   database. Never edit index.html.

   These values are meant to be public. The publishable key identifies the
   project; it grants nothing on its own. Every row in the `loans` schema is
   behind Row Level Security that requires a signed-in parent or borrower, so
   a visitor holding this key and the URL still sees nothing.
   ============================================================================ */
const SUPABASE_URL      = 'https://tauwfxwsfwutzxlfjkhj.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_mioLyVF2eF_2NuEkWa8gkQ_3CVbB2DK';

/* Matches supabase/01_loans_schema.sql. */
const SUPABASE_SCHEMA   = 'loans';
