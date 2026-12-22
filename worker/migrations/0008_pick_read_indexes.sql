-- Indexes that let a pick read only the rows it needs. The free plan allows 5 million D1 rows read a day, and the
-- pick query (src/matching/query.js) checks the person's own rows once for each activity, about 3,500 times.
--
-- interview_choices: the old unique index starts (person_id, picture, ...). The pick does not bind picture, so
-- each check read every interview row of the person: about 32 rows for each activity once the interview was done.
-- This index finds the person's row for one activity directly, and holds answer and shown_at, so the would_not_do
-- and interview_rest checks never read the table.
--
-- recommendations: the recent-pick check used the index on activity_id and read every person's picks of each
-- activity. This index finds the person's picks of one activity directly.
--
-- Both are new indexes only. No row changes. The file has no BEGIN or COMMIT, because D1 refuses them.

CREATE INDEX interview_choices_person_activity ON interview_choices (person_id, activity_id, answer, shown_at);

CREATE INDEX recommendations_person_activity ON recommendations (person_id, activity_id);
