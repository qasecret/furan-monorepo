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

| What you can do                                                                       | Read | Write | Owner |
| ------------------------------------------------------------------------------------- | :--: | :---: | :---: |
| View batches, runs, screenshots, baselines and history                                | Yes  |  Yes  |  Yes  |
| Read results with an API token                                                        | Yes  |  Yes  |  Yes  |
| Approve and reject changes, and undo your own decisions                               |  No  |  Yes  |  Yes  |
| Comment, edit ignore regions, change a step's sensitivity, retry a failed diff        |  No  |  Yes  |  Yes  |
| Merge baselines from one branch to another                                            |  No  |  Yes  |  Yes  |
| Upload screenshots with an API token                                                  |  No  |  Yes  |  Yes  |
| Change project settings: name, main branch, thresholds, retention, automatic approval |  No  |  No   |  Yes  |
| Create, edit, turn on or off, and delete auto rules                                   |  No  |  No   |  Yes  |
| Add and remove the project's members, and change their project roles                  |  No  |  No   |  Yes  |

Some things need a global Admin or Owner, whatever the project role:

- creating projects and users, and changing global roles
- undoing someone else's decision
- choosing the Visual-AI provider and its API key
- **Analytics**, **Audit Log** and **Installations**

An editor or guest who was not added to a project can't see it.

## What a project Owner can do in the dashboard

A project Owner who is not an admin can change the project's settings: open
the account menu and choose **Settings**.

Two of their permissions have no page for them yet. The API accepts these
changes from their signed-in session, but in the dashboard an admin has to
make them:

- **Auto rules** are under **Admin → Auto Rules**, which only admins can open.
- **Project members** are under **Admin → Projects**, which only admins can
  open.

A project Owner who is not an admin also can't add an admin or a global Owner
to the project, change their project role or remove them.

People with Write can merge baselines, but no menu leads them there. The page
is `/projects/<project id>/variations`. Owners also find it in **Settings →
Variations**.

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
can show the old buttons until they reload it.

**Before you make a guest an editor**, check their project roles. Guests added
by an older release have Write stored on their projects. It counts as Read
while they are a guest, and becomes Write when they are an editor.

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

| What you see                        | Why, and what to do                                                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No approve or reject buttons        | You have Read on this project, or you are a guest. Ask an admin for Write. A guest has to become an editor first.                                                       |
| No **Settings** in the account menu | You are not an Owner of this project. Ask an admin.                                                                                                                     |
| "No project assigned"               | You were not added to a project, or you have several and no default. Ask an admin.                                                                                      |
| `403 insufficient_project_role`     | The account has access to the project, but its role is too low. Uploads need Write. Ask an admin to raise the role, or use a token from an account that already has it. |
| `403 not_a_project_member`          | The account was not added to this project, or the project ID is wrong.                                                                                                  |
