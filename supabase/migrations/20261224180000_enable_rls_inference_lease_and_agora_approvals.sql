-- Enable least-privilege RLS on public.atax_inference_sync_lease and public.agora_approval_requests.
-- Both tables are internal control-plane tables accessed exclusively via service_role
-- (SECURITY DEFINER RPCs for atax_inference_sync_lease; server/Worker REST calls for agora_approval_requests).

ALTER TABLE public.atax_inference_sync_lease ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agora_approval_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.atax_inference_sync_lease FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.agora_approval_requests FROM public, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.atax_inference_sync_lease TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agora_approval_requests TO service_role;

DROP POLICY IF EXISTS atax_inference_sync_lease_service_role_all ON public.atax_inference_sync_lease;
CREATE POLICY atax_inference_sync_lease_service_role_all
  ON public.atax_inference_sync_lease
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS agora_approval_requests_service_role_all ON public.agora_approval_requests;
CREATE POLICY agora_approval_requests_service_role_all
  ON public.agora_approval_requests
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
