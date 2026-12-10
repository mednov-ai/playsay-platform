/** The catalog can be rolled back without migrating material IDs or lesson assignments. */
export function teacherMaterialCatalogEnabled() {
  return import.meta.env.VITE_TEACHER_MATERIAL_CATALOG_ENABLED !== "false";
}
