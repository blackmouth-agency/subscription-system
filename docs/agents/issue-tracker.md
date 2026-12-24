# Issue tracker: GitHub Issues

Issues y specs viven en GitHub Issues del repo de cada sistema
(`blackmouth-agency/<repo>`). Todas las operaciones van por `gh`. Plane está
archivado: el histórico y la tabla `LACRE-N → repo#M` están en
`blackmouth/docs/migracion-plane.md`.

## Conventions

- **Create**: `gh issue create --title … --body-file … --label needs-triage`.
- **Read**: `gh issue view N --comments`.
- **List**: `gh issue list --state open --label ready-for-agent`.
- **Sub-issue**: las épicas usan sub-issues nativos.
  `gh api -X POST repos/{owner}/{repo}/issues/{padre}/sub_issues -F sub_issue_id=<id>`,
  con `<id>` = `gh api repos/{owner}/{repo}/issues/N -q .id` (id numérico, no
  el número). Hijos: `gh api repos/{owner}/{repo}/issues/{padre}/sub_issues`.
- **Blocking**: dependencia nativa
  `gh api -X POST repos/{owner}/{repo}/issues/N/dependencies/blocked_by -F issue_id=<id>`
  y, además, `Blocked by: #N, blackmouth-agency/<repo>#M` en la primera línea
  del cuerpo. Un ticket está desbloqueado cuando todos sus bloqueadores están
  cerrados (dentro de implement-spec: cuando ya están en la rama de
  integración).
- **Comment**: `gh issue comment N --body-file …`.
- **States** (labels): `needs-triage` → `ready-for-agent` → `in-progress` →
  `testing`. Hecho = issue cerrado. Cambiar con
  `gh issue edit N --add-label … --remove-label …`.
- **Close**: comentar la explicación y `gh issue close N --reason completed`;
  descartado: `--reason "not planned"` y label `wontfix`. Los PRs cierran su
  issue con `Closes #N` en el cuerpo.

Crear, editar o cerrar issues es tocar GitHub: confirmar con el usuario, salvo
que lo haya pedido explícitamente.

## Pull requests as a triage surface

**PRs as a request surface: no.**

## When a skill says "publish to the issue tracker"

Crear un issue en el repo del sistema al que pertenece el trabajo.

## When a skill says "fetch the relevant ticket"

`gh issue view N --comments` (con `-R blackmouth-agency/<repo>` si es de otro
repo).

## Wayfinding operations

- **Map**: issue con la label `wayfinder:map`.
- **Child ticket**: sub-issue del map con la label `wayfinder:<type>`.
- **Frontier**: sub-issues abiertos del map, sin asignado y sin bloqueadores
  abiertos; el primero en orden gana.
- **Claim**: `gh issue edit N --add-assignee @me`.
- **Resolve**: comentar la respuesta, cerrar y añadir un puntero en
  `## Decisions so far` del map.
