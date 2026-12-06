-- Unified Domain-Tag Taxonomy, Entity Associations, Provenance, and Versioned 3D Coordinates
-- Supports: vision, goal, task, capability, capability_workflow, context, memory, ai_model, provider, provider_account

CREATE TABLE IF NOT EXISTS public.domain_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9._:-]{0,79}$'),
  label text NOT NULL CHECK (char_length(trim(label)) > 0 AND char_length(label) <= 120),
  description text NOT NULL DEFAULT '',
  aliases text[] NOT NULL DEFAULT '{}'::text[],
  parent_tag_id uuid REFERENCES public.domain_tags(id) ON DELETE SET NULL,
  related_slugs text[] NOT NULL DEFAULT '{}'::text[],
  schema_version integer NOT NULL DEFAULT 1,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.entity_domain_tags (
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'vision',
      'goal',
      'task',
      'capability',
      'capability_workflow',
      'context',
      'memory',
      'ai_model',
      'provider',
      'provider_account'
    )
  ),
  entity_id text NOT NULL CHECK (char_length(trim(entity_id)) > 0 AND char_length(entity_id) <= 240),
  tag_id uuid NOT NULL REFERENCES public.domain_tags(id) ON DELETE CASCADE,
  provenance text NOT NULL CHECK (
    provenance IN ('explicit', 'context_derived', 'system_inferred', 'migrated_model_tag')
  ),
  confidence numeric(4,3) NOT NULL DEFAULT 1.000 CHECK (confidence >= 0 AND confidence <= 1),
  context_source_id text,
  extraction_revision text,
  schema_version integer NOT NULL DEFAULT 1,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id, tag_id)
);

CREATE TABLE IF NOT EXISTS public.entity_domain_coordinates (
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'vision',
      'goal',
      'task',
      'capability',
      'capability_workflow',
      'context',
      'memory',
      'ai_model',
      'provider',
      'provider_account'
    )
  ),
  entity_id text NOT NULL CHECK (char_length(trim(entity_id)) > 0 AND char_length(entity_id) <= 240),
  projection_version text NOT NULL CHECK (char_length(trim(projection_version)) > 0 AND char_length(projection_version) <= 80),
  x double precision NOT NULL,
  y double precision NOT NULL,
  z double precision NOT NULL,
  tag_signature text NOT NULL DEFAULT '',
  tag_count integer NOT NULL DEFAULT 0 CHECK (tag_count >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id, projection_version)
);

CREATE INDEX IF NOT EXISTS idx_domain_tags_aliases_gin
  ON public.domain_tags USING gin (aliases);

CREATE INDEX IF NOT EXISTS idx_domain_tags_parent_tag_id
  ON public.domain_tags (parent_tag_id);

CREATE INDEX IF NOT EXISTS idx_entity_domain_tags_entity
  ON public.entity_domain_tags (entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_entity_domain_tags_tag
  ON public.entity_domain_tags (tag_id, entity_type);

CREATE INDEX IF NOT EXISTS idx_entity_domain_tags_provenance
  ON public.entity_domain_tags (entity_type, provenance);

CREATE INDEX IF NOT EXISTS idx_entity_domain_coords_lookup
  ON public.entity_domain_coordinates (projection_version, entity_type, x, y, z);

-- Precedence guard: inferred/context-derived tags never overwrite explicit tags
CREATE OR REPLACE FUNCTION public.atax_upsert_entity_domain_tag_v1(
  entity_type_in text,
  entity_id_in text,
  tag_slug_in text,
  tag_label_in text DEFAULT NULL,
  provenance_in text DEFAULT 'explicit',
  confidence_in numeric DEFAULT 1.0,
  context_source_id_in text DEFAULT NULL,
  extraction_revision_in text DEFAULT NULL,
  metadata_in jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_slug text;
  v_label text;
  v_tag_id uuid;
  v_existing_provenance text;
  v_row public.entity_domain_tags%ROWTYPE;
BEGIN
  v_slug := lower(regexp_replace(trim(coalesce(tag_slug_in, '')), '[^a-z0-9._:-]+', '-', 'g'));
  v_slug := regexp_replace(v_slug, '^-+|-+$', '', 'g');
  IF v_slug = '' OR v_slug !~ '^[a-z0-9][a-z0-9._:-]{0,79}$' THEN
    RAISE EXCEPTION 'Invalid canonical domain tag slug: %', tag_slug_in;
  END IF;

  v_label := coalesce(nullif(trim(tag_label_in), ''), initcap(replace(v_slug, '-', ' ')));

  INSERT INTO public.domain_tags (slug, label)
  VALUES (v_slug, v_label)
  ON CONFLICT (slug) DO UPDATE
    SET updated_at = now()
  RETURNING id INTO v_tag_id;

  SELECT provenance INTO v_existing_provenance
  FROM public.entity_domain_tags
  WHERE entity_type = entity_type_in
    AND entity_id = entity_id_in
    AND tag_id = v_tag_id;

  IF v_existing_provenance = 'explicit' AND provenance_in <> 'explicit' THEN
    SELECT * INTO v_row
    FROM public.entity_domain_tags
    WHERE entity_type = entity_type_in
      AND entity_id = entity_id_in
      AND tag_id = v_tag_id;
    RETURN jsonb_build_object(
      'preserved_explicit', true,
      'slug', v_slug,
      'provenance', v_row.provenance,
      'confidence', v_row.confidence
    );
  END IF;

  INSERT INTO public.entity_domain_tags (
    entity_type,
    entity_id,
    tag_id,
    provenance,
    confidence,
    context_source_id,
    extraction_revision,
    metadata,
    updated_at
  )
  VALUES (
    entity_type_in,
    entity_id_in,
    v_tag_id,
    provenance_in,
    least(1.000, greatest(0.000, coalesce(confidence_in, 1.000))),
    context_source_id_in,
    extraction_revision_in,
    coalesce(metadata_in, '{}'::jsonb),
    now()
  )
  ON CONFLICT (entity_type, entity_id, tag_id) DO UPDATE
    SET provenance = EXCLUDED.provenance,
        confidence = EXCLUDED.confidence,
        context_source_id = coalesce(EXCLUDED.context_source_id, public.entity_domain_tags.context_source_id),
        extraction_revision = coalesce(EXCLUDED.extraction_revision, public.entity_domain_tags.extraction_revision),
        metadata = public.entity_domain_tags.metadata || EXCLUDED.metadata,
        updated_at = now()
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'preserved_explicit', false,
    'slug', v_slug,
    'tag_id', v_tag_id,
    'provenance', v_row.provenance,
    'confidence', v_row.confidence
  );
END;
$$;

REVOKE ALL ON FUNCTION public.atax_upsert_entity_domain_tag_v1(text, text, text, text, text, numeric, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atax_upsert_entity_domain_tag_v1(text, text, text, text, text, numeric, text, text, jsonb) TO service_role;

-- Row Level Security
ALTER TABLE public.domain_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_domain_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entity_domain_coordinates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS domain_tags_service_all ON public.domain_tags;
CREATE POLICY domain_tags_service_all ON public.domain_tags
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS domain_tags_authenticated_read ON public.domain_tags;
CREATE POLICY domain_tags_authenticated_read ON public.domain_tags
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS entity_domain_tags_service_all ON public.entity_domain_tags;
CREATE POLICY entity_domain_tags_service_all ON public.entity_domain_tags
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS entity_domain_tags_authenticated_read ON public.entity_domain_tags;
CREATE POLICY entity_domain_tags_authenticated_read ON public.entity_domain_tags
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS entity_domain_coordinates_service_all ON public.entity_domain_coordinates;
CREATE POLICY entity_domain_coordinates_service_all ON public.entity_domain_coordinates
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS entity_domain_coordinates_authenticated_read ON public.entity_domain_coordinates;
CREATE POLICY entity_domain_coordinates_authenticated_read ON public.entity_domain_coordinates
  FOR SELECT TO authenticated USING (true);

-- Idempotent backfill of existing AI model domain_tags (preserving atax_intelligence_models.domain_tags)
WITH raw_model_tags AS (
  SELECT
    m.model_id AS entity_id,
    regexp_replace(
      regexp_replace(lower(trim(tag)), '[^a-z0-9._:-]+', '-', 'g'),
      '^-+|-+$',
      '',
      'g'
    ) AS slug
  FROM public.atax_intelligence_models m
  CROSS JOIN LATERAL unnest(coalesce(m.domain_tags, '{}'::text[])) AS tag
),
valid_model_tags AS (
  SELECT DISTINCT entity_id, slug
  FROM raw_model_tags
  WHERE slug ~ '^[a-z0-9][a-z0-9._:-]{0,79}$'
)
INSERT INTO public.domain_tags (slug, label)
SELECT DISTINCT slug, initcap(replace(slug, '-', ' '))
FROM valid_model_tags
ON CONFLICT (slug) DO NOTHING;

WITH raw_model_tags AS (
  SELECT
    m.model_id AS entity_id,
    regexp_replace(
      regexp_replace(lower(trim(tag)), '[^a-z0-9._:-]+', '-', 'g'),
      '^-+|-+$',
      '',
      'g'
    ) AS slug
  FROM public.atax_intelligence_models m
  CROSS JOIN LATERAL unnest(coalesce(m.domain_tags, '{}'::text[])) AS tag
),
valid_model_tags AS (
  SELECT DISTINCT entity_id, slug
  FROM raw_model_tags
  WHERE slug ~ '^[a-z0-9][a-z0-9._:-]{0,79}$'
)
INSERT INTO public.entity_domain_tags (entity_type, entity_id, tag_id, provenance, confidence, metadata)
SELECT
  'ai_model',
  v.entity_id,
  dt.id,
  'migrated_model_tag',
  0.900,
  jsonb_build_object('source_table', 'atax_intelligence_models')
FROM valid_model_tags v
JOIN public.domain_tags dt ON dt.slug = v.slug
ON CONFLICT (entity_type, entity_id, tag_id) DO NOTHING;

-- Idempotent backfill of existing WorkSocket domainTags (vision, goal, task)
WITH raw_ws_tags AS (
  SELECT
    lower(ws.socket_type) AS entity_type,
    ws.socket_id AS entity_id,
    regexp_replace(
      regexp_replace(lower(trim(tag_text)), '[^a-z0-9._:-]+', '-', 'g'),
      '^-+|-+$',
      '',
      'g'
    ) AS slug
  FROM public.atax_work_sockets ws
  CROSS JOIN LATERAL jsonb_array_elements_text(
    coalesce(ws.intelligence_requirement->'domainTags', '[]'::jsonb)
  ) AS tag_text
  WHERE lower(ws.socket_type) IN ('vision', 'goal', 'task')
),
valid_ws_tags AS (
  SELECT DISTINCT entity_type, entity_id, slug
  FROM raw_ws_tags
  WHERE slug ~ '^[a-z0-9][a-z0-9._:-]{0,79}$'
)
INSERT INTO public.domain_tags (slug, label)
SELECT DISTINCT slug, initcap(replace(slug, '-', ' '))
FROM valid_ws_tags
ON CONFLICT (slug) DO NOTHING;

WITH raw_ws_tags AS (
  SELECT
    lower(ws.socket_type) AS entity_type,
    ws.socket_id AS entity_id,
    regexp_replace(
      regexp_replace(lower(trim(tag_text)), '[^a-z0-9._:-]+', '-', 'g'),
      '^-+|-+$',
      '',
      'g'
    ) AS slug
  FROM public.atax_work_sockets ws
  CROSS JOIN LATERAL jsonb_array_elements_text(
    coalesce(ws.intelligence_requirement->'domainTags', '[]'::jsonb)
  ) AS tag_text
  WHERE lower(ws.socket_type) IN ('vision', 'goal', 'task')
),
valid_ws_tags AS (
  SELECT DISTINCT entity_type, entity_id, slug
  FROM raw_ws_tags
  WHERE slug ~ '^[a-z0-9][a-z0-9._:-]{0,79}$'
)
INSERT INTO public.entity_domain_tags (entity_type, entity_id, tag_id, provenance, confidence, metadata)
SELECT
  v.entity_type,
  v.entity_id,
  dt.id,
  'explicit',
  1.000,
  jsonb_build_object('source_table', 'atax_work_sockets')
FROM valid_ws_tags v
JOIN public.domain_tags dt ON dt.slug = v.slug
ON CONFLICT (entity_type, entity_id, tag_id) DO NOTHING;
