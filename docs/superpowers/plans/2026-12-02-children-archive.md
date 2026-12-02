# Children Archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff can move a child who left into an archive (hidden from working lists, history kept) and restore it; archiving is refused with every reason listed while money or obligations are open.

**Architecture:** Nullable `archivedAt/archivedById/archiveReason` on `Child`; the child keeps its group. Pure blocker rules in `src/children/archive-calc.ts`; `ChildrenService` gets `archiveCheck/archive/restore`; a shared guard `assertNotArchived` refuses writes; working queries add `archivedAt: null`. CRM adds the archive dialog with blockers, a filter, restore and help.

**Tech Stack:** NestJS 11, Prisma 7 (adapter-pg), Jest; React 19 + MUI 9 + Zustand (CRM `D:\IT\EduNest`, main branch).

**Spec:** `docs/superpowers/specs/2026-12-02-children-archive-design.md`

## Global Constraints

- Backend repo `D:\IT\backend-edu-nest` on `main`; CRM `D:\IT\EduNest` on `main` (NOT `feature/landing-bot-phone`). Do not push.
- Migration: `prisma migrate dev` is blocked by drift → write SQL with `node_modules/prisma/build/index.js migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` (Node 22: `& "$env:NVM_HOME\v22.22.2\node.exe"`), save as `prisma/migrations/20261202090000_child_archive/migration.sql`, then `migrate deploy` and `generate`.
- Error messages (English, exact): `Child cannot be archived` (400, body also has `blockers`), `Child is archived`, `Child is not archived`, `Cannot delete: child has records` (replaces `Cannot delete: child has financial records`), existing `Child not found`.
- Blocker shapes (exact): `{ type: 'debt', amount: string }`, `{ type: 'enrollment', enrollmentId, tariff: { id, name }, startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD' | null }`, `{ type: 'meal_orders', dates: string[] }` (ascending). Blockers listed in that order; all collected.
- Rights: `children: edit` for check/archive/restore; child must be in the effective scope (404 `Child not found`).
- `archiveReason` optional, trimmed, ≤ 500, empty → null.
- Money via `Prisma.Decimal` / `formatMoney`; Kyiv today via `kyivToday()` (`src/tariffs/dates.ts`).
- No code comments; error strings stable; one commit per task, Conventional Commits, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never stage `prisma/schema.prisma` line-ending noise unless it carries this task's change, `.superpowers/`, `img.png`, `media/`, `.idea/`.
- Never edit through `python`.
- Verify per backend task: `npx jest <touched specs>`, `npm run build`, eslint on changed files; final task: `npm test`. CRM: `npm run build` + `npm run lint` (baseline 0 errors / 9 warnings).

## Review Focus

- Debt fully covered by a prepayment of another category or unallocated money: the debt blocker still shows (charges unpaid); the message tells the admin to allocate. Test in Task 1.
- An enrollment ending today is not a blocker; ending tomorrow is. Test in Task 1.
- A cancelled meal order or one dated yesterday is not a blocker. Test in Task 1.
- Restoring then archiving again works (no unique/state leftovers). Test in Task 2.
- Archived child sent as a guest id to a class-group roster or in a register save payload is refused/ignored, never silently marked. Tests in Tasks 3–4.

---

### Task 1: Schema, migration and pure blocker rules

**Files:**
- Modify: `prisma/schema.prisma` (model `Child`: `archivedAt DateTime?`, `archivedById String?`, `archivedBy User? @relation("ChildArchivedBy", fields: [archivedById], references: [id], onDelete: Restrict)`, `archiveReason String?`, `@@index([archivedAt])`; back-relation on `User`)
- Create: `prisma/migrations/20261202090000_child_archive/migration.sql`
- Create: `src/children/archive-calc.ts`, `src/children/archive-calc.spec.ts`

**Interfaces:**
- Produces:
  - `type ArchiveBlocker = { type: 'debt'; amount: string } | { type: 'enrollment'; enrollmentId: string; tariff: { id: string; name: string }; startDate: string; endDate: string | null } | { type: 'meal_orders'; dates: string[] }`
  - `archiveBlockers(input: { charges: ChargeLike[]; enrollments: { id: string; startDate: Date; endDate: Date | null; tariff: { id: string; name: string } }[]; mealOrders: { date: Date; cancelledAt: Date | null }[]; today: Date }): ArchiveBlocker[]`
  - `normalizeArchiveReason(value: string | null | undefined): string | null` (throws `BadRequestException('Invalid archive reason')` when > 500 after trim)

- [ ] **Step 1: Write failing tests** in `archive-calc.spec.ts`: no records → `[]`; one unpaid charge 100.00 with a 40.00 active allocation → `[{ type: 'debt', amount: '60.00' }]`; voided charge ignored; enrollment `endDate` null → enrollment blocker with `endDate: null`, dates `YYYY-MM-DD`; `endDate` = today → none, today+1 → blocker; meal orders today and tomorrow active + one cancelled + one yesterday → `{ type: 'meal_orders', dates: [today, tomorrow] }`; all three present → order debt, enrollment, meal_orders; `normalizeArchiveReason('  ')` → null, 501 chars → throws.
- [ ] **Step 2: Run** `npx jest src/children/archive-calc.spec.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** `archive-calc.ts`: debt = sum over non-voided charges of `amount − activeAllocated(allocations)` (reuse helpers from `src/finance/finance-calc.ts`, export `activeAllocated` there if it is not exported), blocker only when > 0; dates via the existing ISO date helper in `src/tariffs/dates.ts`.
- [ ] **Step 4: Schema + migration** as in Global Constraints; `migrate deploy`, `generate`.
- [ ] **Step 5: Run** the spec → PASS; `npm run build` → ok.
- [ ] **Step 6: Commit** `feat: add child archive fields and blocker rules`.

### Task 2: Archive, restore and list endpoints

**Files:**
- Modify: `src/children/children.service.ts`, `src/children/children.controller.ts`, `src/children/children.service.spec.ts`
- Create: `src/children/dto/archive-child.dto.ts` (`reason?: string`, `@IsOptional() @IsString() @MaxLength(500)`), `src/children/dto/list-children.dto.ts` if the list has no query DTO (`archived?: 'true' | 'false'`)

**Interfaces:**
- Consumes: `archiveBlockers`, `normalizeArchiveReason` (Task 1).
- Produces:
  - `ChildrenService.archiveCheck(id: string, user: AuthenticatedUser): Promise<{ canArchive: boolean; blockers: ArchiveBlocker[] }>`
  - `ChildrenService.archive(id: string, dto: ArchiveChildDto, user: AuthenticatedUser): Promise<ChildView>`
  - `ChildrenService.restore(id: string, user: AuthenticatedUser): Promise<ChildView>`
  - Routes: `GET /children/:id/archive-check`, `POST /children/:id/archive`, `POST /children/:id/restore` (all `@Permission('children', 'edit')`); `GET /children?archived=true` returns only archived, default only active.
  - Child views gain `archivedAt: string | null`, `archiveReason: string | null`, `archivedBy: { id, firstName, lastName } | null`.

- [ ] **Step 1: Failing tests:** check returns blockers from loaded records; archive with blockers → `BadRequestException` whose response is `{ message: 'Child cannot be archived', blockers }` (assert `getResponse()`); archive success: child locked `FOR UPDATE` (`$queryRaw` called), sets fields, ends memberships (`classGroupMember.updateMany` where `endDate` null or > today → today), revokes active bot links (`botParentLink.updateMany` with `revokedAt`, `revokedById`), records audit `children` update with `archivedAt`/`archiveReason`; archiving an archived child → 400 `Child is archived`; restore clears fields, not archived → 400 `Child is not archived`; restore then archive again succeeds; outside scope → 404 `Child not found`; list default adds `archivedAt: null`, `archived=true` adds `archivedAt: { not: null }`; delete blocked message is `Cannot delete: child has records`.
- [ ] **Step 2: Run** `npx jest src/children` → FAIL.
- [ ] **Step 3: Implement.** `archive` runs in `$transaction`: lock child, re-load charges (with allocations), enrollments (with tariff), meal orders `date >= today`, compute blockers, throw `new BadRequestException({ message: 'Child cannot be archived', blockers })` when non-empty, then update. `archiveCheck` loads the same data without a lock. Route `archive-check` declared before any `:id` catch-all conflicts.
- [ ] **Step 4: Run** `npx jest src/children` → PASS; `npm run build`.
- [ ] **Step 5: Commit** `feat: archive and restore children`.

### Task 3: Hide archived children from working lists and rosters

**Files (add `archivedAt: null` to the child filter; tests in each touched service spec):**
- `src/attendance/register.service.ts` (group roster, unmarked counts), `src/daily-notes/daily-notes.service.ts` (roster, expected, pending), `src/meals/meal-orders.service.ts` (orders list, `today`), `src/classes/lessons.service.ts` (members roster and `guests` lookup), `src/timetable/lessons.service.ts`, `src/timetable/subgroups.service.ts` (candidates), `src/dashboard/dashboard.service.ts` (register, debts, meals counts), `src/parent-cabinet/parent-cabinet.service.ts` (`/me/family` omits; child routes 404 via the ownership lookup — update `src/common/ownership.ts` `assertOwnChild` to require `archivedAt: null`), `src/meals-bot/meals-bot-links.service.ts` (phone lookup and manual picker), `src/finance/finance.service.ts` balances list only if it is the debts working list (keep reports untouched).

**Interfaces:**
- Consumes: `Child.archivedAt` (Task 1).
- Produces: nothing new; behaviour only.

- [ ] **Step 1: Failing tests:** for each service, assert the Prisma `where` for children includes `archivedAt: null` (register roster, daily-notes roster, meal orders today, classes roster members and guests, timetable lessons, subgroup candidates, dashboard, family, `assertOwnChild`, bot lookup). Classes guests: an archived guest id is ignored like an unknown id.
- [ ] **Step 2: Run** the touched specs → FAIL.
- [ ] **Step 3: Implement** the filters. Reports (`src/reports/*`) and finance card stay unfiltered.
- [ ] **Step 4: Run** touched specs → PASS; `npm run build`.
- [ ] **Step 5: Commit** `feat: hide archived children from working lists`.

### Task 4: Refuse writes for archived children + docs

**Files:**
- Create: `src/children/archive-guard.ts` (+ `archive-guard.spec.ts`)
- Modify (call the guard inside the existing transaction, after the child lookup): `src/tariffs/enrollments.service.ts` `create`, `src/tariffs/adaptation.service.ts` `create`, `src/classes/packages.service.ts` `purchase`, `src/classes/class-groups.service.ts` `addMember`, `src/classes/lessons.service.ts` `mark` (any marked child archived → 400), `src/meals/meal-orders.service.ts` `create` (covers parents and bot), `src/attendance/register.service.ts` `save`, `src/daily-notes/daily-notes.service.ts` `save`, `src/timetable/lessons.service.ts` `save`, `src/attendance/notices.service.ts` `createForParent`, `src/online-payments/online-payments.service.ts` `createLink` and the parent invoice entry, `src/children/children.service.ts` group move in `update`? no: card edits stay allowed.
- Modify: `CLAUDE.md` (new «Domain: children archive» bullet list with routes, rules, errors; Frontend API-changes bullet), `docs/superpowers/specs/...` unchanged.

**Interfaces:**
- Produces: `assertNotArchived(client: Prisma.TransactionClient | PrismaService, childIds: string | string[]): Promise<void>` → 400 `Child is archived` when any id is archived.

- [ ] **Step 1: Failing tests:** guard throws for an archived id, passes for active/unknown ids (unknown is the caller's 404); one test per call site that an archived child yields 400 `Child is archived` (mock `child.findMany`/`findFirst` returning `archivedAt`); finance writes (payments, voids) untouched.
- [ ] **Step 2: Run** touched specs → FAIL.
- [ ] **Step 3: Implement** guard + call sites.
- [ ] **Step 4: Run** `npm run lint` then `git diff` (lint rewrites files), `npm run build`, `npm test` → all pass.
- [ ] **Step 5: Commit** `feat: refuse writes for archived children`.

### Task 5: CRM archive UI and help (`D:\IT\EduNest`, main)

**Files:**
- Modify: `src/shared/api/children.ts` (types `ArchiveBlocker`, `ArchiveCheck`; child type gains `archivedAt`, `archiveReason`, `archivedBy`; `archiveCheck(id)`, `archive(id, reason?)`, `restore(id)`, list param `archived`), `src/pages/children/model/childrenStore.ts`, `src/pages/children/ui/ChildrenPage.tsx` (toggle «Архів»; row chip «В архіві»; row actions «Перенести в архів» / «Повернути з архіву»; delete stays), new `src/pages/children/ui/ArchiveChildDialog.tsx`, `src/shared/api/errorMessages.ts` (`Child cannot be archived` → «Неможливо перенести в архів», `Child is archived` → «Дитина в архіві», `Child is not archived` → «Дитина не в архіві», `Cannot delete: child has records` → «Неможливо видалити: у дитини є записи (оплати, табель, обіди тощо). Перенесіть її в архів», `Invalid archive reason` → «Причина задовга»), `src/pages/help/model/helpContent.ts` (new item after `people-child-move`: id `people-child-archive`).
- Dialog: on open calls `archiveCheck`; blockers rendered as a list, Ukrainian:
  - debt: «Борг {amount} грн — прийміть оплату, розподіліть вільні кошти або анулюйте нарахування» + link to the child's finance page;
  - enrollment: «Тариф «{tariff.name}» з {dd.mm.yyyy}{endDate ? ' до ' + dd.mm.yyyy : ' без дати завершення'} — поставте дату завершення не пізніше сьогодні» + link to tariffs/enrollment;
  - meal_orders: «Замовлені обіди: {dd.mm, …} — скасуйте замовлення» + link to meals.
  - Without blockers: optional reason field (≤ 500), text «Дитина зникне з груп, табеля, харчування і списків. Історія оплат лишиться у звітах. Участь у гуртках закриється сьогоднішньою датою, прив'язки в Telegram-боті буде відкликано». Confirm disabled while blockers exist; on a 400 with `blockers` in the body, replace the list with them.
  - Restore: confirm dialog «Повернути з архіву? Гуртки й прив'язки в боті відновіть вручну».
- Help item `people-child-archive`: why deletion is refused, what archive hides and keeps, the three blockers and how to fix each, what is refused while archived (tariffs, гуртки, packages, meals, marks; payments and refunds allowed), restore.

- [ ] **Step 1:** Implement API client + store + page + dialog + translations + help, following existing page/dialog patterns in `src/pages/children`.
- [ ] **Step 2:** `npm run build` → ok; `npm run lint` → 0 errors / 9 warnings.
- [ ] **Step 3:** Manual check against local backend (port 3002, CRM 5174): child with debt shows blockers; settled child archives and disappears; filter «Архів» shows it; restore works.
- [ ] **Step 4: Commit** (EduNest) `feat: archive and restore children`.
