# Triage Labels

The skills speak in terms of five canonical triage state roles and two category
roles. In this repo's tracker (Plane, project LACRE) the **state roles are
workflow states**, not labels; the **category roles are labels**.

## State roles → Plane states

| Role in mattpocock/skills | State in Plane    | Group     | Meaning                                  |
| ------------------------- | ----------------- | --------- | ---------------------------------------- |
| `needs-triage`            | `needs-triage`    | backlog   | Maintainer needs to evaluate this issue  |
| `needs-info`              | `needs-info`      | backlog   | Waiting on reporter for more information |
| `ready-for-agent`         | `ready-for-agent` | unstarted | Fully specified, ready for an AFK agent  |
| `ready-for-human`         | `ready-for-human` | unstarted | Requires human implementation            |
| `wontfix`                 | `wontfix`         | cancelled | Will not be actioned                     |

After triage, work moves through the execution states: `in-progress` (branch
created) → `testing` (PR open) → `done` (PR merged).

A work item has exactly one state, so it carries exactly one state role. To
apply a role, set the state (`workitem update`, `state = <UUID>` from
`state list`), not a label.

## Category roles → Plane labels

| Role in mattpocock/skills | Label in Plane | Meaning                    |
| ------------------------- | -------------- | -------------------------- |
| `bug`                     | `bug`          | Something is broken        |
| `enhancement`             | `enhancement`  | New feature or improvement |
