import { stableId } from "./identity.js";

export interface DemoTeamMember {
  key: string;
  id: string;
  email: string;
  displayName: string;
  role: "editor" | "viewer";
  discipline: string;
}

/**
 * Showcase teammates. Their passwords are random bytes generated on every
 * seed run and immediately hashed, so these accounts exist only to make
 * assignees, avatars and the Everyone filter real — nobody can sign in as
 * them and no new public credential is created.
 */
export const DEMO_TEAM: DemoTeamMember[] = [
  {
    key: "maya",
    id: stableId(101),
    email: "maya.chen@demo.flowboard.dev",
    displayName: "Maya Chen",
    role: "editor",
    discipline: "Product lead",
  },
  {
    key: "diego",
    id: stableId(102),
    email: "diego.ramirez@demo.flowboard.dev",
    displayName: "Diego Ramírez",
    role: "editor",
    discipline: "Frontend engineer",
  },
  {
    key: "sofia",
    id: stableId(103),
    email: "sofia.patel@demo.flowboard.dev",
    displayName: "Sofia Patel",
    role: "editor",
    discipline: "Backend engineer",
  },
  {
    key: "lucas",
    id: stableId(104),
    email: "lucas.meyer@demo.flowboard.dev",
    displayName: "Lucas Meyer",
    role: "editor",
    discipline: "Platform / DevOps",
  },
  {
    key: "ana",
    id: stableId(105),
    email: "ana.torres@demo.flowboard.dev",
    displayName: "Ana Torres",
    role: "editor",
    discipline: "QA & design",
  },
  {
    key: "noah",
    id: stableId(106),
    email: "noah.kim@demo.flowboard.dev",
    displayName: "Noah Kim",
    role: "viewer",
    discipline: "Stakeholder",
  },
];
