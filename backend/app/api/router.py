"""Top-level v1 API router.

The routers of an optional module (app.modules) answer 404 while it is off."""
from fastapi import APIRouter, Depends

from app import modules
from app.api.v1 import (
    access_admin,
    admin_notifications,
    architecture_journey,
    arkflows,
    audit,
    auth,
    backup,
    calendar,
    change_log,
    change_proposals,
    change_statistics,
    comments,
    csv_import,
    custom_reports,
    directory,
    document_metadata,
    edges,
    flags,
    gap_analys,
    gap_tasks,
    glossary,
    graph_snapshots,
    health,
    home_banners,
    home_blocks,
    import_,
    installation,
    my_surveys,
    node_content,
    nodes,
    nulaagesanalys,
    object_proposals,
    org_settings,
    platform_import,
    principle_document,
    principles,
    published_reports,
    report_names,
    report_tags,
    search,
    seed,
    solution_sketches,
    statistics,
    surveys,
    sync,
    target_architecture,
    theme,
    users,
    views,
    workspaces,
)

api_router = APIRouter(prefix="/api/v1")

api_router.include_router(health.router)
api_router.include_router(nodes.router)
api_router.include_router(node_content.router)
api_router.include_router(access_admin.router)
api_router.include_router(flags.router)
api_router.include_router(change_proposals.node_router)
api_router.include_router(change_proposals.router)
api_router.include_router(object_proposals.router)
api_router.include_router(calendar.router, dependencies=[Depends(modules.requires("calendar"))])
api_router.include_router(directory.router)
api_router.include_router(change_log.router, dependencies=[Depends(modules.requires("calendar"))])
api_router.include_router(flags.all_flags_router)
api_router.include_router(edges.router)
api_router.include_router(views.router)
api_router.include_router(import_.router)
api_router.include_router(platform_import.router)
api_router.include_router(principles.router, dependencies=[Depends(modules.requires("governance"))])
api_router.include_router(principle_document.router, dependencies=[Depends(modules.requires("governance"))])
api_router.include_router(search.router)
api_router.include_router(seed.router)
api_router.include_router(theme.router)
api_router.include_router(org_settings.router)
api_router.include_router(installation.router)
api_router.include_router(csv_import.router)
api_router.include_router(audit.router)
api_router.include_router(backup.router)
api_router.include_router(sync.router)
api_router.include_router(users.router)
api_router.include_router(auth.router)
api_router.include_router(target_architecture.router, dependencies=[Depends(modules.requires("governance"))])
api_router.include_router(home_blocks.router)
api_router.include_router(home_banners.router)
api_router.include_router(custom_reports.router)
api_router.include_router(solution_sketches.router)
api_router.include_router(surveys.router, dependencies=[Depends(modules.requires("surveys"))])
api_router.include_router(published_reports.router, dependencies=[Depends(modules.requires("surveys"))])
api_router.include_router(report_tags.router)
api_router.include_router(report_names.router)
api_router.include_router(my_surveys.router, dependencies=[Depends(modules.requires("surveys"))])
api_router.include_router(comments.router)
api_router.include_router(admin_notifications.router)
api_router.include_router(document_metadata.router)
api_router.include_router(glossary.router, dependencies=[Depends(modules.requires("glossary"))])
api_router.include_router(change_statistics.router, dependencies=[Depends(modules.requires("changes"))])
api_router.include_router(nulaagesanalys.router, dependencies=[Depends(modules.requires("governance"))])
api_router.include_router(gap_analys.router, dependencies=[Depends(modules.requires("governance"))])
api_router.include_router(gap_tasks.router, dependencies=[Depends(modules.requires("governance"))])
api_router.include_router(architecture_journey.router)
api_router.include_router(graph_snapshots.router)
api_router.include_router(statistics.router)
api_router.include_router(workspaces.router, dependencies=[Depends(modules.requires("collaboration"))])
# Arkitekten is a neighbouring product (its own service, like the Integration
# Platform); the module decides whether this installation shows its scenes.
api_router.include_router(arkflows.router, dependencies=[Depends(modules.requires("arkitekten"))])
