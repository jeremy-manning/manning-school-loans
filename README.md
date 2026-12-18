# Family School Loans

> **Who wrote this.** Lisa designed the tracker and its rules and built the
> first version with Claude (Anthropic's AI) in a chat. Claude then revised it
> for this setup at Jeremy's request: the code, the database scripts, the tests
> and this README are AI-written, and Jeremy and Lisa reviewed and directed the
> work.

A small website that tracks what each kid borrows from their parents for school
and what they pay back.

- **Parents** see everyone, approve or reject requests, record money given or
  payments received, lower a balance, and remove an entry made by mistake.
- **Each kid** signs in with their own email and sees only their own loan. They
  can request money for the current semester onward (up to the limit for each
  Fall or Spring semester, none after graduation) and report payments. Both
  wait for a parent's approval. A parent can still record money that was given
  for a semester that has ended.
- **Past semesters** are shown only if money was recorded against them.
- **No interest** and no minimum payment.
- **Payment plans:** a set amount each month, or paid off over a set number of
  months. The schedule follows the live balance. A missed payment stays marked
  past due until it is paid.
- **Email alerts:** parents hear when a kid requests money, reports a payment
  or changes their plan. The kid hears when a parent approves, rejects or
  removes an entry.
- **Nothing is erased.** Removed entries stay in the history, marked removed,
  and every change is logged in `loans.transactions_history`.

The site records payments only. No money moves through it.

## How it is put together

| Piece | Where |
|---|---|
| The page | `dist_static/`, published by GitHub Pages. Built from `source/`. |
| Sign-in and records | Supabase, in a schema named `loans` |
| Emails | Resend, sending from the family's own domain: sign-in links by SMTP, alerts by API |

The published page contains no names, emails or loan data. Privacy is enforced
by database rules, not by the page: a kid cannot read a sibling's loan even
with technical tricks. The family's emails live only in `supabase/family.txt`,
which is never committed.

To see the page with pretend data, add `?demo` to its address.

## Working on it

```bash
cd source && python3 build_static.py     # rebuild dist_static/index.html
cd source && node run_tests.js           # page logic and build checks
supabase/tests/run_db_tests.sh           # database rules, on a throwaway local Postgres
```

Edit `source/`, never `dist_static/index.html`. The deploy workflow rebuilds
the page and refuses to publish if the committed copy differs from the source
or a test fails.

## First-time setup

Menu names below were checked against the Resend, Supabase and GitHub
documentation on 2026-12-18. Dashboards get rearranged; the direct links are
the stable part.

1. **Resend** (resend.com; free plan: 100 emails a day, 3,000 a month):
   - Domains → Add Domain. Resend recommends a subdomain such as
     `family.example.com`. Choose a region.
   - Add the DNS records it lists (DKIM and SPF, as TXT and MX or as CNAME
     records) wherever the domain's DNS is managed. Verification usually
     takes about 15 minutes and can take up to 72 hours.
   - API Keys → Create API Key, with "Sending access", restricted to that
     domain. The key is shown only once.
2. **Supabase dashboard:**
   - Authentication → Email (under Notifications) → SMTP Settings
     (`/dashboard/project/_/auth/smtp`): enable custom SMTP with a sender
     address at the verified domain, host `smtp.resend.com`, port `465`,
     username `resend`, and the API key as the password. Without this,
     Supabase only emails members of the Supabase organization, so the kids
     could never get a sign-in link. Custom SMTP starts at 30 emails an hour.
   - Vault: store the same API key as a secret named `resend_api_key`. If the
     Vault screen is hard to find, run this yourself in the SQL Editor instead,
     with the real key: `select vault.create_secret('<key>', 'resend_api_key');`
   - API settings (`/dashboard/project/_/settings/api`) → Exposed schemas:
     add `loans`, and save.
   - Authentication → URL Configuration
     (`/dashboard/project/_/auth/url-configuration`) → Redirect URLs: add the
     page's exact address, trailing slash included. Leave Site URL alone;
     another family page uses it.
3. **Database:** run `supabase/01_loans_schema.sql`, then
   `supabase/02_email_alerts.sql` (which turns on the `pg_net` extension).
4. **Family:** copy `supabase/family.example.txt` to `supabase/family.txt`,
   fill it in, run `python3 supabase/make_seed.py`, apply the `03_seed.sql` it
   writes, then delete `03_seed.sql`.
5. **Accounts:** in Authentication → Users → Add user, create an account for
   each kid's email. If only "Send invitation" is offered, use it: the
   invitation link opens the family's other page (the Site URL), which will
   say they are not authorised there, but it signs them in, and the loan
   tracker's address then works. Afterwards, under Authentication → Sign In /
   Providers, turn off "Allow new users to sign up"; existing users can still
   sign in.
6. **Test:** as a kid, request a small amount; as a parent, approve it. Both
   emails should arrive (check spam the first time). Sign-in links expire
   after an hour, and a person can request one only once a minute.
7. **Past loans:** enter money already given with "Record money given,"
   picking the past semester and date.
8. **GitHub Pages:** in the repository, Settings → Pages → Build and
   deployment → Source: GitHub Actions.

## Day to day

- **Signing in:** enter your email and click the link that arrives.
- **Signing out** also signs a parent out of the other family pages at the
  same web address.
- **Changing a graduation semester or a semester limit:** edit the row in
  Supabase's Table Editor, schema `loans`, table `borrowers`.
- **Adding or changing an email:** edit `loans.parents` or `loans.borrowers`
  the same way. A new person also needs an account (setup step 5).
- **An email didn't arrive:** check spam, then Resend → Emails, which lists every message and whether it was delivered.
  A failed email never blocks saving or approving.
