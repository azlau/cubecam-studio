# Hosting behind a login (Cloudflare Pages + Access)

GitHub Pages serves the app to anyone who has the address. Cloudflare can host the same app and put an email login in front of it, so only people you allow can open it. Cloudflare's Zero Trust plan is free for up to 50 users. Only the app's code is hosted: videos and labels always stay in each person's own dataset folder.

Cloudflare renames dashboard menus from time to time. If a name below doesn't match, look for the closest one.

## 1. Host the app on Cloudflare Pages

1. Create a free account at <https://dash.cloudflare.com/sign-up>.
2. Go to **Workers & Pages → Create → Pages → Connect to Git**. Allow Cloudflare access to GitHub, granting **only** this repository.
3. Pick the repository and set:
   - **Project name:** something hard to guess, e.g. `cc-n42odjfc97`. It becomes the address `https://<project name>.pages.dev`.
   - **Production branch:** `main`
   - **Framework preset:** None
   - **Build command:** `./build.sh _site`
   - **Build output directory:** `_site`
4. Click **Save and Deploy**. After about a minute the site is at `https://<project name>.pages.dev`. Its version label should show the commit, e.g. `Version 2db3ae5`.
5. Stop public preview copies: in the project's **Settings → Builds** (or **Branch control**), set preview deployments to **None**. Otherwise every other branch gets its own public address.

Every push to `main` now deploys automatically, like GitHub Pages did.

## 2. Put a login in front of it (Cloudflare Access)

1. Open **Zero Trust** from the Cloudflare dashboard (or <https://one.dash.cloudflare.com>). The first time, choose a team name and the **Free** plan. Cloudflare may ask for a payment method even for the free plan; the free plan costs $0.
2. Go to **Access → Applications → Add an application → Self-hosted**.
   - **Application name:** CubeCam Studio
   - **Session duration:** how long a sign-in lasts, e.g. 1 month.
   - **Domain / public hostname:** `<project name>.pages.dev`. If you kept preview deployments, add a second hostname `*.<project name>.pages.dev`.
3. Add a policy:
   - **Action:** Allow
   - **Include → Emails:** the addresses of everyone who may use the app. **Emails ending in** works for a whole domain, e.g. `@utoronto.ca`.
4. **Login method:** keep **One-time PIN**. People type their email address and get a code by email; nobody needs a password or account.
5. Save. Test in a private browser window: `https://<project name>.pages.dev` should show Cloudflare's login page, and the app after you enter the code.

## 3. Switch over

1. Open the new address and sign in. Install the app again from there (**Install app**, bottom left), and choose your dataset folder once more. A new address counts as a new site to the browser. Recordings and labels in the folder are not affected.
2. Uninstall the old GitHub Pages app.
3. Turn off the public copy: in GitHub, open the repository's **Settings → Pages** and unpublish the site. Then the workflow `.github/workflows/pages.yml` can be deleted.

## Notes

- **Offline:** the installed app still opens without internet. While you're online and your sign-in has expired, it says *You're signed out* with a **Sign in** button. Updates arrive again after you sign in.
- **Adding people:** edit the policy's email list in Zero Trust. Changes take effect immediately.
- **Limits:** the free plan allows 50 users. If an email address leaks, the login still blocks the site. Only your list of addresses controls access.
