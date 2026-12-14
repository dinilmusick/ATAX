-- ATAX Messaging Group Chats (Slack-like channels with ATAX Remotes, MCP agents, and LLM models)
CREATE TABLE IF NOT EXISTS public.atax_remote_chat_groups (
  group_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  member_worker_ids TEXT[] NOT NULL DEFAULT '{}'::text[],
  created_by TEXT NOT NULL DEFAULT 'owner',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_atax_remote_chat_groups_updated
  ON public.atax_remote_chat_groups (updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_atax_remote_chat_groups_members
  ON public.atax_remote_chat_groups USING GIN (member_worker_ids);

ALTER TABLE public.atax_remote_chat_groups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "atax_remote_chat_groups_service_all" ON public.atax_remote_chat_groups;
CREATE POLICY "atax_remote_chat_groups_service_all"
  ON public.atax_remote_chat_groups
  FOR ALL
  USING (true)
  WITH CHECK (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'atax_remote_chat_groups'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.atax_remote_chat_groups;
    END IF;
  END IF;
END
$$;
