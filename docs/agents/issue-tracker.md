# Issue tracker: Plane

Issues y specs viven como work items en Plane, proyecto **LACRE**
(`project_id = 0cf77a19-fa86-4a80-93f9-e10f1970ac3a`). Todas las operaciones
van por el MCP `mcp__plane` (desde codemode). GitHub (`gh`) es solo para código,
PRs y CI: no crear issues en GitHub.

## Conventions

- **Create**: `workitem create` con `project_id`, `name`, `description_html`
  (o `description_stripped`). Estado por defecto: `needs-triage`.
- **Read**: `workitem retrieve_by_identifier` con `workitem_identifier: "LACRE-N"`;
  comentarios con `workitem_comment list` (`project_id`, `workitem_id`).
- **List**: `workitem list` con `project_id` y `pql` (ver `get_pql_reference`);
  los UUID de estado y label se resuelven antes con `state list` / `label list`.
- **Sub-issue**: `parent = <UUID del padre>` en `create` o `update`. Las épicas
  son work items padre sin tipo (los tipos de work item no están disponibles).
  Hijos de un padre: `pql = 'childOf("LACRE-N")'`.
- **Blocking**: las relaciones de Plane no están disponibles en esta instancia (404).
  Poner `Blocked by: LACRE-N, LACRE-M` en la primera línea de la descripción.
  Un ticket está desbloqueado cuando todos sus bloqueadores están en `done` o `wontfix`.
- **Comment**: `workitem_comment create` con `comment_html` (HTML).
- **Labels**: solo categoría (`bug`, `enhancement`) y `wayfinder:*`.
  `workitem manage_label` con `add_label_id` / `remove_label_id`
  (UUID, desde `label list`).
- **States** (los roles de triage son estados, no labels; ver
  `triage-labels.md`): `needs-triage` → `needs-info` | `ready-for-agent` |
  `ready-for-human` | `wontfix`; luego `in-progress` (rama creada) →
  `testing` (PR abierto) → `done` (PR fusionado). Cambiar con
  `workitem update` y `state = <UUID>` (desde `state list`).
- **Close**: comentar la explicación y luego mover a `done` (completado) o
  `wontfix` (descartado).

Modificar Plane es tocar un servicio externo: confirmar con el usuario antes de
crear, editar o cerrar work items, salvo que lo haya pedido explícitamente.

## Pull requests as a triage surface

**PRs as a request surface: no.**

## When a skill says "publish to the issue tracker"

Crear un work item en LACRE.

## When a skill says "fetch the relevant ticket"

`workitem retrieve_by_identifier` con el identificador `LACRE-N`.

## Wayfinding operations

- **Map**: work item padre con la label `wayfinder:map`.
- **Child ticket**: work item con `parent = <map>` y label `wayfinder:<type>`.
- **Frontier**: hijos del map (`childOf`) en estado abierto, sin asignado y sin
  bloqueadores abiertos en su línea `Blocked by`; el primero en orden gana.
- **Claim**: `workitem manage_assignee` con `add_user_id` del usuario actual.
- **Resolve**: comentar la respuesta, mover a `done` y añadir un puntero en
  `## Decisions so far` del map.
