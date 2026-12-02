insert into public.capabilities (slug,name,description,status,metadata)
values (
  'ci',
  'CI',
  'Provider-neutral continuous integration capability for building, linting, testing, workflow execution, repository checks, and bounded repair operations. Uses FMRL-backed temporary repositories for remote CI and distributes execution across configured provider accounts.',
  'active',
  jsonb_build_object(
    'execution_model','provider_neutral',
    'fmrl_pool_lifetime_hours',48,
    'fmrl_pool_rotation','created_at_plus_48h',
    'load_balancing','provider_account_weighted',
    'parallelism','across_provider_accounts',
    'repository_backing_providers',jsonb_build_array('github','gitlab','bitbucket'),
    'compute_providers',jsonb_build_array('github','gitlab','bitbucket','circleci','azure_devops'),
    'vault_credentials',true
  )
)
on conflict (slug) do update set
  name=excluded.name,
  description=excluded.description,
  status=excluded.status,
  metadata=excluded.metadata,
  updated_at=now();

with c as (select id from public.capabilities where slug='ci')
insert into public.capability_services
  (capability_id,slug,name,description,service_type,provider_id,transport,base_url,supported_features,operations,environment_ids,status,metadata)
select c.id,v.slug,v.name,v.description,'api',v.provider_id,'api',null,v.supported_features,v.operations,'[]'::jsonb,'active',v.metadata
from c
cross join (values
  ('github-ci','GitHub Actions','GitHub repository and Actions execution service.','github',
    jsonb_build_array('build','lint','test','workflow_dispatch','checks','repository_backing','fmrl_pool'),
    jsonb_build_array('build','lint','test','workflow','checks','pool_create','pool_reuse','pool_rotate','pool_delete'),
    jsonb_build_object('repository_pool',true,'pool_lifetime_hours',48,'account_scoped',true,'adapter_implemented',true)),
  ('gitlab-ci','GitLab CI','GitLab repository and CI execution service.','gitlab',
    jsonb_build_array('build','lint','test','pipeline','checks','repository_backing','fmrl_pool'),
    jsonb_build_array('build','lint','test','pipeline','checks','pool_create','pool_reuse','pool_rotate','pool_delete'),
    jsonb_build_object('repository_pool',true,'pool_lifetime_hours',48,'account_scoped',true,'adapter_implemented',false)),
  ('bitbucket-ci','Bitbucket Pipelines','Bitbucket repository and Pipelines execution service.','bitbucket',
    jsonb_build_array('build','lint','test','pipeline','checks','repository_backing','fmrl_pool'),
    jsonb_build_array('build','lint','test','pipeline','checks','pool_create','pool_reuse','pool_rotate','pool_delete'),
    jsonb_build_object('repository_pool',true,'pool_lifetime_hours',48,'account_scoped',true,'adapter_implemented',false)),
  ('circleci','CircleCI','CircleCI compute and workflow execution service.','circleci',
    jsonb_build_array('build','lint','test','workflow','compute'),
    jsonb_build_array('build','lint','test','workflow','compute'),
    jsonb_build_object('repository_pool',false,'compute_provider',true,'account_scoped',true,'adapter_implemented',false)),
  ('azure-devops-ci','Azure DevOps Pipelines','Azure DevOps repository/pipeline and hosted CI execution service.','azure_devops',
    jsonb_build_array('build','lint','test','pipeline','checks','compute','repository_backing','fmrl_pool'),
    jsonb_build_array('build','lint','test','pipeline','checks','compute','pool_create','pool_reuse','pool_rotate','pool_delete'),
    jsonb_build_object('repository_pool',true,'pool_lifetime_hours',48,'account_scoped',true,'adapter_implemented',false))
) as v(slug,name,description,provider_id,supported_features,operations,metadata)
on conflict do nothing;
