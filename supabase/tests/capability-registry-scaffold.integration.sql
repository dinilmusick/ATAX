select plan(8);

select has_table('public', 'capabilities', 'capabilities table exists');
select has_table('public', 'capability_skills', 'capability_skills table exists');
select has_table('public', 'capability_endpoints', 'capability_endpoints table exists');
select has_table('public', 'capability_mcp_servers', 'capability_mcp_servers table exists');
select has_table('public', 'capability_mcp_tools', 'capability_mcp_tools table exists');
select has_table('public', 'capability_mcp_exports', 'capability_mcp_exports table exists');
select has_function('public', 'atax_mcp_capabilities_search_v1', ARRAY['text'], 'capability discovery RPC exists');
select has_column('public', 'capability_endpoints', 'confirmation_required', 'endpoint safety metadata exists');

select * from finish();
