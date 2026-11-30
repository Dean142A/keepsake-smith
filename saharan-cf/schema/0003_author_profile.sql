-- The 2026 design puts an author portrait and a role line on every post
-- ("Lead Writer, Saharan Styles") and four contributor portraits on the
-- homepage. WordPress carried neither, so both are added here and left null;
-- the templates fall back to initials and a generic role until they are set.
--
--   UPDATE users SET role_title = 'Lead Writer, Saharan Styles' WHERE login = '...';
--   UPDATE users SET avatar_media_id = <media id> WHERE login = '...';

ALTER TABLE users ADD COLUMN role_title TEXT;
