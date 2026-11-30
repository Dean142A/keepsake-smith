#!/usr/bin/env bash
# Export the WordPress tables we care about from the loaded MySQL copy as JSON.
# Usage: scripts/export-mysql.sh <socket> <database> <outdir>
set -euo pipefail

SOCK="${1:?socket}"
DB="${2:?database}"
OUT="${3:?outdir}"
MYSQL_BIN="${MYSQL_BIN:-$HOME/Library/Application Support/Local/lightning-services/mysql-8.0.35+4/bin/darwin-arm64/bin/mysql}"

mkdir -p "$OUT"
# --default-character-set=utf8mb4 is NOT optional: the client otherwise
# negotiates latin1 and silently turns every character outside it (Yoruba
# diacritics such as KÍLẸ̀ŃTÀR, for one) into a literal "?" during export.
q() { "$MYSQL_BIN" --socket="$SOCK" --default-character-set=utf8mb4 -uroot -N --raw "$DB" -e "$1"; }

# JSON_ARRAYAGG keeps us clear of TSV escaping entirely.
emit() { # emit <name> <select-list> <from/where>
  local name="$1" cols="$2" rest="$3"
  q "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT($cols)), JSON_ARRAY()) FROM $rest" > "$OUT/$name.json"
  printf '  %-14s %s\n' "$name" "$(wc -c < "$OUT/$name.json" | tr -d ' ') bytes"
}

echo "exporting from $DB:"

emit users \
  "'id',u.ID,'login',u.user_login,'display_name',u.display_name,'email',u.user_email,
   'slug',u.user_nicename,'registered',u.user_registered,'url',u.user_url" \
  "wp_users u"

emit user_meta \
  "'user_id',m.user_id,'k',m.meta_key,'v',m.meta_value" \
  "wp_usermeta m WHERE m.meta_key IN ('description','wp_capabilities','first_name','last_name')"

emit terms \
  "'id',tt.term_taxonomy_id,'term_id',t.term_id,'taxonomy',tt.taxonomy,'slug',t.slug,
   'name',t.name,'description',tt.description,
   'parent',tt.parent,'count',tt.count" \
  "wp_term_taxonomy tt JOIN wp_terms t ON t.term_id = tt.term_id
   WHERE tt.taxonomy IN ('category','post_tag')"

emit posts \
  "'id',p.ID,'type',p.post_type,'slug',p.post_name,'title',p.post_title,
   'excerpt',p.post_excerpt,'content',p.post_content,
   'status',p.post_status,'author',p.post_author,'date',p.post_date,'modified',p.post_modified,
   'comment_status',p.comment_status,'parent',p.post_parent,'mime',p.post_mime_type,
   'guid',p.guid" \
  "wp_posts p WHERE p.post_type IN ('post','page','attachment')
     AND p.post_status IN ('publish','draft','pending','private','inherit')"

emit post_terms \
  "'post_id',tr.object_id,'term_taxonomy_id',tr.term_taxonomy_id" \
  "wp_term_relationships tr
   JOIN wp_term_taxonomy tt ON tt.term_taxonomy_id = tr.term_taxonomy_id
   JOIN wp_posts p ON p.ID = tr.object_id
   WHERE tt.taxonomy IN ('category','post_tag') AND p.post_type IN ('post','page')"

emit post_meta \
  "'post_id',m.post_id,'k',m.meta_key,'v',m.meta_value" \
  "wp_postmeta m JOIN wp_posts p ON p.ID = m.post_id
   WHERE p.post_type IN ('post','page','attachment')
     AND m.meta_key IN ('_thumbnail_id','_wp_attached_file','_wp_attachment_metadata',
                        '_wp_attachment_image_alt','rank_math_description','rank_math_title',
                        'rank_math_focus_keyword','rank_math_primary_category',
                        'rank_math_canonical_url','rank_math_robots')"

emit comments \
  "'id',c.comment_ID,'post_id',c.comment_post_ID,'parent',c.comment_parent,
   'author',c.comment_author,'email',c.comment_author_email,
   'url',c.comment_author_url,'content',c.comment_content,
   'approved',c.comment_approved,'date',c.comment_date,'ip',c.comment_author_IP,
   'agent',c.comment_agent,'user_id',c.user_id,'ctype',c.comment_type" \
  "wp_comments c JOIN wp_posts p ON p.ID = c.comment_post_ID"

emit options \
  "'k',o.option_name,'v',o.option_value" \
  "wp_options o WHERE o.option_name IN ('blogname','blogdescription','siteurl','home',
     'permalink_structure','posts_per_page','page_on_front','show_on_front','page_for_posts',
     'category_base','tag_base','date_format','timezone_string','default_comment_status',
     'comment_moderation','sticky_posts','admin_email','thumbnail_size_w','medium_size_w',
     'large_size_w','medium_large_size_w')"

echo "done -> $OUT"
