# Architecture Diagram

Azure HorizonDB Starter runs Field Notes as one container serving a browser UI and a protected TypeScript API. These views describe the checked-in application and Bicep configuration, not a fresh inspection of the deployed Azure environment.

## Application Architecture

Solid arrows show runtime requests or database traffic. Dotted arrows show deployment, image delivery, DNS configuration or log collection. The database is a managed service outside the VNet; its private endpoint is inside the endpoints subnet.

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart TD
    subgraph AClient["Client"]
        ABrowser["Browser - Vite UI and MSAL"]
    end
    AEntra["Microsoft Entra ID"]
    subgraph AAzure["Azure resource group"]
        ARegistry["Container Registry - Basic"]
        ALogs["Log Analytics workspace"]
        subgraph AVnet["VNet - private database connectivity"]
            subgraph AApps["Apps subnet - environment integration"]
                subgraph AEnvironment["Container Apps environment - public HTTPS"]
                    AApp["Node.js API and static UI - 0 to 2 replicas"]
                    AJob["Temporary migration and check job"]
                end
            end
            subgraph AEndpoints["Endpoints subnet"]
                APrivateEndpoint["HorizonDB private endpoint"]
            end
        end
        ADns["Private DNS zone - linked to VNet"]
        ADatabase[("Azure HorizonDB - PostgreSQL 17")]
    end
    subgraph ADelivery["Approved deployment workstation"]
        ADeploy["Azure Developer CLI and Bicep"]
    end

    ABrowser -->|"Authorization code and PKCE"| AEntra
    ABrowser -->|"HTTPS UI and bearer-token API calls"| AApp
    AApp -->|"Fetch cached signing keys over HTTPS"| AEntra
    AApp -->|"TLS 5432 - restricted application role"| APrivateEndpoint
    AJob -->|"TLS 5432 - mode-specific database role"| APrivateEndpoint
    APrivateEndpoint -->|"Private Link - public DB access disabled"| ADatabase
    ADns -.->|"Private endpoint name resolution"| AApp
    ADns -.->|"Private endpoint name resolution"| AJob
    ARegistry -.->|"Image pull with AcrPull identity"| AApp
    ARegistry -.->|"Same image and AcrPull identity"| AJob
    AApp -.->|"Environment collects redacted stdout"| ALogs
    AJob -.->|"Environment collects job stdout"| ALogs
    ADeploy -.->|"Create app registration via Microsoft Graph"| AEntra
    ADeploy -.->|"Build and publish image"| ARegistry
    ADeploy -.->|"Run migration gate before app rollout"| AJob
    ADeploy -.->|"Deploy revision after migration gate"| AApp

    classDef client fill:#e8f5ef,stroke:#24745a,color:#143e30
    classDef identity fill:#f0eafa,stroke:#7652a1,color:#382650
    classDef cloud fill:#eaf3ff,stroke:#0078d4,color:#12344d
    classDef data fill:#fff4d6,stroke:#ad7914,color:#513b12
    classDef control fill:#f1f3f5,stroke:#687583,color:#27333f
    class ABrowser client
    class AEntra identity
    class AApp,AJob,ARegistry,APrivateEndpoint,ADns cloud
    class ADatabase data
    class ADeploy,ALogs control
```

### Technology Stack Summary

| Layer | Technology | Version | Purpose |
| --- | --- | --- | --- |
| Browser | TypeScript, Vite, MSAL Browser | 5.x, 7.x, 4.x | Notebook UI, delegated sign-in and memory-only token cache |
| Application | Node.js, Express | 24 container runtime, 5.x | One process serves static UI assets and JSON REST endpoints |
| Authentication | jose, Microsoft Entra ID | 6.x, v2 tokens | Validate signatures, issuer, audience, tenant, expiry and delegated scope |
| Request protection | express-rate-limit | 8.x | Separate per-process client-IP budgets for API and database readiness |
| Data access | node-postgres | 8.x | Parameterized owner-filtered SQL and bounded verified-TLS connections |
| Storage | Azure HorizonDB | PostgreSQL 17 | Persist notes and the immutable migration ledger |
| Compute and images | Container Apps, Container Registry | Consumption, Basic | Zero to two API replicas and managed-identity image pulls |
| Private connectivity | Private Link, private DNS | Azure managed services | Route database connections through the VNet private endpoint |
| Deployment | Azure Developer CLI, Bicep, AVM | azd 1.35.1+, pinned modules | Provision resources and enforce the publish, migration and rollout lifecycle |
| Observability | Structured JSON, Log Analytics | PerGB2018 workspace | Correlate requests, failures and job logs without recording credentials |

### Data Storage & External Services

HorizonDB stores `field_notes.note` and `field_notes.schema_migrations` in the `postgres` database. The application role can perform note CRUD and read migration history; it cannot administer the database or apply schema changes. The independent workshop SQL table is not application storage.

Microsoft Entra ID authenticates browser users through authorization code with PKCE. The API fetches and caches public signing keys, then validates JWTs locally; it does not ask Entra to introspect every API request. Microsoft Graph is used only during deployment to create/configure the app registration and service principal, not as a runtime data API.

The private DNS zone is `privatelink.horizondb.azure.com`. HorizonDB public access is disabled, while the frontend environment permits public HTTPS. The Basic registry also has an authenticated public endpoint, not a private endpoint. Its user-assigned managed identity has registry-scoped AcrPull, not database authentication rights. Log Analytics receives container output through the managed environment; no Application Insights SDK is configured.

The temporary job uses the published application image. Apply mode uses the bootstrap administrator to perform transactional migrations and configure the restricted role; check mode uses application credentials to verify the ledger without changing schema. A failed gate blocks app rollout. GitHub Actions validates, tests, builds and packages locally on its runners; it does not deploy to Azure.

### Key Architectural Decisions

- **One image, explicit trust boundaries:** static UI and API share an origin, but tokens stay in the browser's memory and database passwords stay server-side. The database is reachable only through private connectivity with certificate validation.
- **Ownership comes from verified identity:** the API derives `tid:oid` from a signed delegated token and binds every note query/mutation to that owner. Browser-supplied ownership is rejected.
- **Deployment is a gated operation:** approval precedes provisioning or publishing; immutable migration versions and SHA-256 checksums gate rollout. Rate-limit counters are replica-local, and optional alert/budget resources are not part of the default deployment.

## Component Relationships

The main protected note-request path is shown below. Public configuration and health probes are separate route branches: configuration shares the API budget, readiness has its own budget before database access, and liveness does not query the database.

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart LR
    subgraph CPresentation["Presentation"]
        CUi["Notebook UI and session state"]
        CRequest["HTTP client and request correlation"]
    end
    subgraph CApplication["API pipeline"]
        CLimits["API request limit"]
        CAuth["JWT verification and caller binding"]
        CRoutes["Note routes and owner-filtered SQL"]
        CValidation["Shared note validation"]
    end
    subgraph CData["Data access"]
        CConfig["Database configuration"]
        CPool["Restricted application pool"]
        CSchema[("Notes and migration ledger")]
    end
    subgraph CDeployment["Migration process"]
        CRunner["Migration entry point"]
        CEngine["Transactional migration engine"]
        CFiles["Versioned SQL files"]
    end
    subgraph CInfrastructure["Cross-cutting concerns"]
        CTelemetry["Request and failure telemetry"]
    end

    CUi -->|"Protected JSON API requests"| CRequest
    CRequest -->|"HTTPS and bearer token"| CLimits
    CLimits -->|"Within API budget"| CAuth
    CAuth -->|"Verified caller"| CRoutes
    CRoutes -->|"Validate submitted content"| CValidation
    CRoutes -->|"Parameterized owner-scoped queries"| CPool
    CConfig -->|"TLS and connection bounds"| CPool
    CPool -->|"Note CRUD and ledger reads"| CSchema
    CConfig -->|"Mode-specific connection settings"| CRunner
    CRunner -->|"Apply or check"| CEngine
    CFiles -->|"SQL and SHA-256 checksums"| CEngine
    CEngine -->|"SQL client, transaction and advisory lock"| CSchema
    CTelemetry -.->|"Wrap HTTP requests"| CLimits
    CLimits -.->|"Log correlated throttling"| CTelemetry
    CAuth -.->|"Log rejected authentication"| CTelemetry
    CRoutes -.->|"Log failures and request outcomes"| CTelemetry
    CRunner -.->|"Log migration outcomes"| CTelemetry

    classDef presentation fill:#e8f5ef,stroke:#24745a,color:#143e30
    classDef application fill:#eaf3ff,stroke:#0078d4,color:#12344d
    classDef storage fill:#fff4d6,stroke:#ad7914,color:#513b12
    classDef operation fill:#f1f3f5,stroke:#687583,color:#27333f
    class CUi,CRequest presentation
    class CLimits,CAuth,CRoutes,CValidation application
    class CSchema storage
    class CConfig,CPool,CRunner,CEngine,CFiles,CTelemetry operation
```

### Component Inventory

| Component | Layer | Type | Responsibility |
| --- | --- | --- | --- |
| [Notebook UI](../../../../../src/web/main.ts) | Presentation | Browser module | Manage sign-in, session recovery, editor state, pagination and note actions |
| [HTTP client](../../../../../src/web/request.ts) | Presentation | Request helper | Bound request time, preserve safe request references and avoid automatic write retries |
| [API composition](../../../../../src/api/index.ts) | Application | Process entry point | Build the database pool, configure token verification, start the HTTP server and handle shutdown |
| [Request limits](../../../../../src/api/app.ts) | Application | Middleware | Enforce independent API/readiness budgets and return logged, correlated HTTP 429 responses |
| [Token verification](../../../../../src/api/auth.ts) | Application | Authentication component | Verify delegated JWTs and derive the signed-in owner |
| [Note routes](../../../../../src/api/app.ts) | Application | Express handlers | Validate request shape, enforce owner-scoped SQL, paginate and map HTTP outcomes |
| [Note validation](../../../../../src/shared/notes.ts) | Application | Shared validation module | Normalize valid input and reject invalid content or caller-supplied ownership |
| [Public configuration and probes](../../../../../src/api/app.ts) | Application | Express handlers | Expose public Entra IDs, liveness and a bounded database readiness probe |
| [Database configuration](../../../../../src/api/config.ts) | Data access | Configuration module | Require server-side settings, validate ports, enforce remote TLS and bound pool/query timeouts |
| [Application pool](../../../../../src/api/index.ts) | Data access | SQL connection pool | Execute queries using the restricted application role; routes access the pool directly, without a repository/service abstraction |
| [Notes and ledger](../../../../../sql/migrations/001_notes.sql) | Data access | SQL schema | Store owner-bound notes; the migration engine creates and maintains the separate checksum ledger |
| [Migration entry point](../../../../../src/api/migrate.ts) | Deployment | Job process | Select apply/check credentials and report success or failure |
| [Migration engine](../../../../../src/api/migrations.ts) | Deployment | Transactional SQL component | Check immutable history, take an advisory lock, apply pending SQL and configure role grants in apply mode |
| [Versioned SQL](../../../../../sql/migrations) | Deployment | Migration inputs | Supply ordered schema changes whose checksums must match recorded history |
| [Telemetry](../../../../../src/api/telemetry.ts) | Infrastructure | Middleware and logging helpers | Generate request IDs, measure latency, bound route labels and redact failure diagnostics |

Infrastructure evidence: [platform and private networking](../../../../../infra/modules/platform.bicep), [registry and image-pull identity](../../../../../infra/modules/bootstrap.bicep), [app revision](../../../../../infra/app.bicep), [private job](../../../../../infra/modules/migration.bicep), [identity bootstrap/configuration](../../../../../infra/main.bicep) and [azd lifecycle](../../../../../azure.yaml).

Operational limits and remaining live checks are documented in [operations](../../../../../docs/operations.md), [Azure acceptance](../../../../../docs/acceptance.md) and [the release checklist](../../../../../docs/public-release.md). These diagrams do not add resources, expose deployment identifiers or certify production readiness.
