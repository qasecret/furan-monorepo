---
title: 3. Create a token
sidebar_label: Create a token
---

# 3. Create a token

Your tests authenticate with an API token, a `furan_pat_…` value
sent as a `Bearer` token. It acts as the account that created it.

## You need

- A Furan account that can upload to the project from
  [step 2](create-project.md): an admin, or an editor with the **Write** or
  **Owner** role on it.

## Steps

Where you create it depends on your role. The dialog is the same.

- **Admins:** **Admin → API Tokens → Create token**. (Admins who open
  `/account/tokens` land here too.)
- **Editors:** open **API tokens** at `/account/tokens` (also in the account
  menu), or press ⌘K / Ctrl+K and choose "API tokens", then click
  **Create token**.

Then:

1. Enter a **Label** that says where the token will be used, for example
   `CI - main`. Keep **Access: SDK & CI**, pick the project this job uploads
   to under **Project**, keep the 90-day expiry, and click **Create**.
2. Click **Copy**. The token is shown **once**: Furan stores only its hash, so
   nobody can show it to you again.
3. Store it somewhere safe, typically your CI's secret store, as
   `FURAN_API_TOKEN`.
4. Tick "I've stored this token securely and understand it won't be shown
   again." and click **Close**.

A token works on the project you bound it to (with **All my projects**, on
the projects its account was added to) until it expires. It can do no more
there than its account's
[project role](../administration/roles-and-permissions.md#api-tokens) allows:
with Read it can fetch results but not upload. It can save the first baseline
of a new test but never approves a change against an existing baseline, and it
can't create tokens or use admin features: those need a signed-in session.

## You should see

The token in the list, with its label and "Never" under **Last used**. After
your first upload, **Last used** updates.

## If it doesn't work

- **Lost the token:** delete it and create a new one. There is no way to
  recover it.
- **Uploads fail with 401:** the token was copied incompletely or was
  deleted. Create a new one.
- **SDK & CI can't be chosen:** your role on the project is Read, so a token
  for it can only read. Ask an admin for Write.
- **`403 insufficient_project_role`:** your role on the project is Read, so
  your tokens can't upload there. Ask an admin for Write, or use a token from
  an account that has it.

---

**Previous:** [2. Sign in and create a project](create-project.md) · **Next:** [4. Send your first upload](first-upload.mdx)
