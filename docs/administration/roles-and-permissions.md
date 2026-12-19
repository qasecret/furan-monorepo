---
title: Roles and permissions
sidebar_label: Roles and permissions
---

# Roles and permissions

Two roles decide what someone can do in Furan:

- Their **global role** (Owner, Admin, Editor or Guest) applies to the whole
  install.
- Their **project role** (Owner, Write or Read) applies to one project. An
  editor can have Write on one project and Read on another.

Owner exists in both. A **global Owner** runs the install. A **project Owner**
looks after one project.

## Global roles

| Global role | What it is for                                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Owner**   | Everything an admin can do. Once there is an owner, only an owner can make, demote, deactivate or reactivate another owner. |
| **Admin**   | Runs the install: users, projects, project access, auto rules, analytics and the audit log. Acts as Owner in every project. |
| **Editor**  | The usual role. Works only in the projects they were added to, with the role they have there.                               |
| **Guest**   | Views only. Sees only the projects they were added to, and never has more than Read there.                                  |

Admins set global roles in **Admin → Members**.

**A fresh install has an admin but no owner.** While there is no active owner,
an admin can make another person Owner. Nobody can change their own role, so
the first admin can't promote themselves. You don't need an owner to run
Furan.

## Project roles

| What you can do                                                                                | Read | Write | Owner |
| ---------------------------------------------------------------------------------------------- | :--: | :---: | :---: |
| View batches, runs, screenshots, baselines and history                                         | Yes  |  Yes  |  Yes  |
| Read results with an API token                                                                 | Yes  |  Yes  |  Yes  |
| Approve and reject changes, and undo your own decisions                                        |  No  |  Yes  |  Yes  |
| Comment, edit ignore regions, change a run's sensitivity, retry a failed diff                  |  No  |  Yes  |  Yes  |
| Set a run's status by hand: **Force passed** or **Force failed**, under **More** in the viewer |  No  |  Yes  |  Yes  |
| Merge baselines from one branch to another                                                     |  No  |  Yes  |  Yes  |
| Upload screenshots with an API token                                                           |  No  |  Yes  |  Yes  |
| Change project settings: name, main branch, thresholds, retention, automatic approval          |  No  |  No   |  Yes  |
| Create, edit, turn on or off, and delete auto rules                                            |  No  |  No   |  Yes  |
| Add and remove the project's members, and change their project roles                           |  No  |  No   |  Yes  |

Some things need a global Admin or Owner, whatever the project role:

- creating projects and users, and changing global roles
- undoing someone else's decision
- choosing the Visual-AI provider and its API key
- **Analytics**, **Audit Log** and **Installations**

An editor or guest who was not added to a project can't see it.

## What a project Owner can do in the dashboard

A project Owner who is not an admin can change the project's settings.

**Settings** in the account menu opens your default project, or your only one,
whichever project is on screen. It isn't there if you are not an Owner of that
project, or if you have several projects and no default. That goes for admins
too.

For any other project, open `/projects/<project id>/settings`. The project ID
is in the address bar on every page of the project, for example when you follow
a link to one of its batches. See
[Find the project ID](../getting-started/create-project.md#find-the-project-id).
Admins also see it in the address after opening the project under **Admin →
Projects**.

Two of their permissions have no page for them yet. The API accepts these
changes from their signed-in session, but in the dashboard an admin has to
make them:

- **Auto rules** are under **Admin → Auto Rules**, which only admins can open.
- **Project members** are under **Admin → Projects**, which only admins can
  open.

A project Owner who is not an admin also can't add an admin or a global Owner
to the project, change their project role or remove them.

People with Write can merge baselines, but no menu leads them there. The page
is `/projects/<project id>/variations`. Owners also find it in the project's
**Settings → Variations**.

## Give someone access to a project

You need to be an admin. The person needs an account first: create one in
**Admin → Members → Create user**.

**For one project:** open **Admin → Projects**, choose the project and click
**Add member**. Enter their email and pick a **Role in this project**. New
members get Write unless you choose another role, and guests always get Read.
To change a role later, use the **Project role** column in the same table.

**For several projects at once:** in **Admin → Members**, click **Projects** in
the person's row. Turn on each project and pick a role for it. Then choose
their **Default project**, where they land when they sign in. Someone with two
or more projects needs one: without it they see "No project assigned".

To take access away, click **Remove** in the project's member table.

A change applies from the person's next request. A page they already have open
can lag behind:

- It can show the old buttons until they reload it.
- Live updates check access only when they connect. Someone you removed from a
  project keeps getting them until they close or reload the page, or the
  connection drops.
- Screenshots can keep loading for up to 30 seconds. Ones their browser already
  loaded can stay in its cache for 5 minutes.

### Before you make a guest an editor

A guest can have a higher project role stored than the Read they get. It takes
effect as soon as they become an editor. This applies to:

- guests added to a project in v1.1.35 or older, who have Write stored
- editors who were made guests, who keep the roles they had

**The dashboard shows Read for a guest even when a higher role is stored**, so
you can't check this by looking. Do one of these instead:

- **Before you promote them:** in **Admin → Members**, click **Projects** in
  their row, then **Save**, without changing anything. This stores Read on all
  their projects.
- **Right after you promote them:** open the same dialog. It now shows the
  stored roles. Set the ones you want and click **Save**.

## API tokens

An API token acts as the person who created it, so it can do no more on a
project than they can:

- A token whose creator has Read can fetch results but can't upload. Furan
  answers `403 insufficient_project_role`.
- If the creator's project role is lowered, their tokens are limited from the
  next request. Removing them from the project ends access for their tokens
  too.
- The token's own **Access** still applies. A **Read-only** token never
  uploads, even for a project Owner.

Use an account with **Write** on the project for CI.

**Admins' tokens.** An admin's token bound to one project works there as Owner.
With **All my projects**, it works only on the projects the admin was added
to, and as Owner on those. In both cases the token's **Access** still limits
it. An admin who creates a project is added to it automatically.

No API token can add, change or remove project members. That needs a person
signed in to the dashboard, and a token gets `403 session_required`.

See [Create a token](../getting-started/create-token.md).

## If it doesn't work

| What you see                                                     | Why, and what to do                                                                                                                                                                                                   |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No approve or reject buttons                                     | You have Read on this project, or you are a guest. Ask an admin for Write. A guest has to become an editor first.                                                                                                     |
| No **Settings** in the account menu, or it opens another project | The menu only covers your default project, or your only one. For another project you are an Owner of, open [its address](#what-a-project-owner-can-do-in-the-dashboard). If you are not an Owner of it, ask an admin. |
| "No project assigned"                                            | You were not added to a project, or you have several and no default. Ask an admin.                                                                                                                                    |
| `403 insufficient_project_role`                                  | The account has access to the project, but its role is too low. Uploads need Write. Ask an admin to raise the role, or use a token from an account that already has it.                                               |
| `403 not_a_project_member`                                       | The account was not added to this project, or the project ID is wrong.                                                                                                                                                |
