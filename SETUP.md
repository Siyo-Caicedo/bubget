# Bubget setup guide (no coding needed)

Time: about 45 minutes, once. Cost: $0. You need your Windows PC, your iPhone, and your wife's phone.

You will make three free accounts and connect them:

- **GitHub** hosts the app (the website you add to your Home Screens).
- **Supabase** stores your data (private, Sydney servers).
- **GitHub Actions** (part of GitHub) sends the Sunday summary and keeps Supabase awake.

---

## Step 1. Put the app on GitHub (10 min, on your PC)

1. Go to **github.com** and sign in.
2. Top right **+** → **New repository**.
   - Name: `bubget`
   - Choose **Public**. Free GitHub Pages only works with public repos. Only the *code* is public. Your money data lives in Supabase, never in GitHub.
   - Tick **Add a README file** → **Create repository**.
3. Unzip `bubget.zip` on your PC.
4. In your new repo click **Add file → Upload files**. Open the unzipped folder, select **everything inside it** (including the `.github`, `js`, `vendor`, `icons`, `supabase` and `scripts` folders) and drag it onto the page. Use Chrome or Edge, because they upload folders properly.
5. Click **Commit changes**.
6. Check that you can see `index.html` and the folder `.github/workflows` in the repo. If `.github` is missing, Windows hid it: open the repo, click **Add file → Create new file**, type `.github/workflows/bubget-jobs.yml` as the name, paste in the contents of that file from the zip, and commit.

## Step 2. Create the database (10 min)

1. Go to **supabase.com** → **Start your project** → sign up with GitHub (easiest).
2. **New project**:
   - Name: `bubget`
   - Database password: click **Generate**, then save it in your password manager. You will rarely need it.
   - Region: **Sydney (ap-southeast-2)**
   - Plan: **Free**
3. Wait about 2 minutes while it sets up.
4. In the left menu open **SQL Editor** → **New query**. Open `supabase/schema.sql` from the zip in Notepad, copy all of it, paste it in, and press **Run**. You should see "Success. No rows returned".

## Step 3. Login settings and keys (5 min)

1. Left menu → **Authentication** → **Sign In / Providers** (on some screens it's **Providers → Email**). Turn **off** "Confirm email" and save. You'll turn off sign-ups in Step 5.
2. Left menu → **Project Settings** → **API Keys** (on older screens it's **API**). You need two things:
   - **Project URL**, which looks like `https://abcdxyz.supabase.co` (also shown under **Data API**)
   - **anon public** key, or on newer screens the **Publishable key** (starts with `sb_publishable_`)
3. In your GitHub repo click `config.js` → the ✏️ pencil icon. Replace `https://YOUR-PROJECT-ID.supabase.co` and `YOUR-ANON-PUBLIC-KEY` with your values (keep the quote marks). Click **Commit changes**.

> ⚠️ Never paste the **service_role** / **secret** key into `config.js`. That key only goes into GitHub *Secrets* in Step 6.

## Step 4. Turn on the website (2 min)

1. In the repo go to **Settings → Pages**.
2. Under **Build and deployment**, set Source to **Deploy from a branch**, Branch to **main** and folder to **/ (root)**, then click **Save**.
3. Wait 1–2 minutes and refresh. Your app link appears, like `https://YOUR-GITHUB-NAME.github.io/bubget/`.

## Step 5. Set up both phones (10 min)

**You (iPhone):**
1. Open the link in **Safari**.
2. Tap **First time? Create a login** and enter your email and a password.
3. Type your name → **Start our budget**. 🎉
4. Tap your round initial (top right) → **Share code** and send it to your wife.
5. Add to Home Screen: tap Safari's **Share** button → **Add to Home Screen** → **Add**. From now on, always open Bubget from this icon.

**Your wife:**
1. Open the same link. On iPhone use Safari; on Android use Chrome.
2. Create her own login → type her name → enter the code → **Join budget**.
3. Add to Home Screen. On iPhone: Share → Add to Home Screen. On Android: Chrome ⋮ menu → **Add to Home screen** / **Install app**.

**Then lock the door** (back on your PC in Supabase): **Authentication → Sign In / Providers** → turn **off** "Allow new users to sign up" and save. Even before this, a stranger who signs up sees nothing: the app only shows data to the two people in your budget, and the code stops working once there are two of you.

## Step 6. Sunday summary notifications (10 min, optional but nice)

1. On your PC open `https://YOUR-GITHUB-NAME.github.io/bubget/make-keys.html` → **Make my keys**. Keep that tab open.
2. Edit `config.js` in GitHub again and paste the **Public key** into `VAPID_PUBLIC_KEY`. Commit.
3. In the GitHub repo go to **Settings → Secrets and variables → Actions → New repository secret**. Add these 5, one at a time:

| Name | Value |
|---|---|
| `SUPABASE_URL` | your Project URL from Step 3 |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API Keys → **service_role** key (or the newer **Secret key**, `sb_secret_…`). Click "Reveal". |
| `VAPID_PUBLIC_KEY` | the public key from the keys page |
| `VAPID_PRIVATE_KEY` | the private key from the keys page |
| `VAPID_SUBJECT` | `mailto:` followed by your email, e.g. `mailto:me@example.com` |

4. Close the keys page. Don't save the private key anywhere else.
5. Go to the **Actions** tab. If GitHub asks, click **I understand my workflows, go ahead and enable them**.
6. On **each phone**, open Bubget **from the Home Screen icon** → tap your initial → **Weekly summary on this phone** → **Allow**. You should get a "All set!" notification.
7. To test the real summary: **Actions** → **Bubget jobs** → **Run workflow** → type `weekly` → **Run workflow**. Both phones should buzz within a minute.

From now on it runs by itself every **Sunday at 7pm** (6pm in winter, because GitHub runs on UTC). Every day it also pings the database so Supabase doesn't pause it.

## Your weekly routine (2 minutes)

1. In your bank's app or website, export or download transactions as **CSV** (or Excel).
2. Open Bubget → **⬆️ Import** → pick whose account it is → **Choose bank file**. On iPhone the file is in **Files → Downloads**.
3. Check the preview → **Import**. Duplicates are skipped automatically, so overlapping date ranges are fine.
4. Tap anything marked 🧐 and pick a category. Bubget asks "Always put this in…?" Say yes, and it learns.

Cash spending: tap the big **+** anywhere.

---

## Good to know

- **Is my data private?** Yes. Each person logs in, and the database only shows rows from your own budget. The key in `config.js` is designed to be public; it can't read anything without a login. The secret service key lives only in GitHub Secrets.
- **Backups:** the free plan has none. Once a month tap your initial → **Download a backup**.
- **"Your project is going to be paused" email:** the daily ping should prevent it. If it ever pauses, open supabase.com → your project → **Resume**. Nothing is lost.
- **Forgot password:** Supabase → Authentication → Users → click the person → **Send password recovery**.
- **iPhone notifications stopped:** Apple sometimes drops them. Open Bubget from the Home Screen and tap **Weekly summary on this phone** again.
- **Updating the app:** edit files in GitHub. Phones pick up the change the next time the app is opened twice.
- **Free limits:** 500 MB of data (decades of transactions for two people). You will not hit it.
