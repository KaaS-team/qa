// Generated from schemas/knowledge.v1.json by scripts/gen-contracts.ts. Do not edit.

/** The app knowledge graph that exploration builds and test generation reads. */
export type KnowledgeV1 = {
  schema: "knowledge.v1";
  app: string;
  /** ISO 8601 timestamp. */
  generated_at: string;
  routes: Array<Route>;
  features: Array<Feature>;
  logins: Array<Login>;
  edges: Array<Edge>;
};

export type Route = {
  id: string;
  path: string;
  title?: string;
  requires_login?: boolean;
};

export type Feature = {
  id: string;
  name: string;
  /** Route ids. */
  routes: Array<string>;
};

export type Login = {
  id: string;
  persona: string;
  /** Route id of the login page. */
  route: string;
  /** Name of the secret holding the credentials, never the credentials. */
  secret_ref: string;
};

export type Edge = {
  from: string;
  to: string;
  /** What the user does to move from one route to the other. */
  action: string;
};
