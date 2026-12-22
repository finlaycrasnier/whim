-- Whim's schema change for placing a person by a map point (README, "The city of a request").
--
-- people gains two columns:
--   home_latitude, home_longitude  the approximate centre of the town the person lives in, as the agent sends it
--                                  with home_area (record_person_data home_location). Both are set or both are NULL.
--                                  The city of a request with no where is the city whose cover holds this point.
--
-- Every person who signed up before this change did so while Whim served only San Francisco, so a person with no
-- stored city gets san_francisco.
-- The file has no BEGIN or COMMIT, because D1 refuses them.

ALTER TABLE people ADD COLUMN home_latitude REAL CHECK (home_latitude BETWEEN -90 AND 90);

ALTER TABLE people ADD COLUMN home_longitude REAL CHECK (home_longitude BETWEEN -180 AND 180);

UPDATE people SET city = 'san_francisco' WHERE city IS NULL;
