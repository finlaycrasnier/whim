-- Whim's third schema change: the person vector build (see "Learning from replies" in planning/03-architecture.md).
--
-- taste_numbers.built_with_embedding_version is the active embedding version when the taste numbers were built.
-- It is set on every build, also when the build gives no person vector. Why: embedding_version must be empty when
-- person_vector is empty (a check in 0001), so a person with no vector would otherwise carry no version, and a new
-- embedding version could not tell that their numbers are out of date. The rebuild rule reads this column with
-- built_at_counter and score_values_version.
--
-- A new column with no default changes no row. Matching reads it only when settings.active_embedding_version is
-- set, so a Worker without this migration still works while no vectors are active.

ALTER TABLE taste_numbers ADD COLUMN built_with_embedding_version TEXT;
