export type SkillCategory =
  | 'languages'
  | 'frameworks'
  | 'databases'
  | 'cloud and devops'
  | 'tools'
  | 'soft and domain skills';
export type SkillEntry = { name: string; category: SkillCategory; aliases: string[] };

const groups: Array<[SkillCategory, string]> = [
  [
    'languages',
    'JavaScript,TypeScript,Python,Java,C++,C#,C,.NET,Go,Rust,Kotlin,Swift,Scala,Ruby,PHP,Perl,Elixir,Erlang,Haskell,Clojure,F#,Dart,Julia,R, MATLAB, Bash,PowerShell,SQL,HTML,CSS,XML,JSON,YAML,Groovy,Lua,Fortran,COBOL,Assembly,Solidity,Move,Objective-C,Visual Basic,VB.NET,OCaml,Prolog,Scheme,Common Lisp,Delphi,Pascal,Apex,ABAP,PL/SQL,T-SQL,GraphQL,WebAssembly,Shell scripting',
  ],
  [
    'frameworks',
    'React,Next.js,Angular,Vue.js,Nuxt.js,Svelte,SvelteKit,Node.js,Express,NestJS,Fastify,Koa,Hono,Django,Flask,FastAPI,Starlette,Spring Boot,Spring,Quarkus,Micronaut,Ruby on Rails,Laravel,Symfony,CodeIgniter,ASP.NET Core,Blazor,Entity Framework,Flutter,React Native,Ionic,Android SDK,Jetpack Compose,SwiftUI,TensorFlow,PyTorch,Keras,scikit-learn,Hugging Face,LangChain,LangGraph,Redux,Zustand,React Query,TanStack Query,Vuex,Pinia,Remix,Astro,Gatsby,Webpack,Vite,Rollup,Parcel,Tailwind CSS,Bootstrap,Material UI,Chakra UI,Storybook',
  ],
  [
    'databases',
    'PostgreSQL,MySQL,MariaDB,SQLite,Microsoft SQL Server,Oracle Database,MongoDB,CouchDB,DynamoDB,Cassandra,ScyllaDB,Redis,Valkey,Memcached,Elasticsearch,OpenSearch,Snowflake,BigQuery,Redshift,ClickHouse,DuckDB,Databricks,Neo4j,ArangoDB,InfluxDB,TimescaleDB,QuestDB,Firestore,Firebase Realtime Database,FaunaDB,PlanetScale,Neon,Supabase,Prisma,TypeORM,Sequelize,Drizzle ORM,SQLAlchemy,Hibernate,Entity Framework Core,Data modeling,Database normalization,Index optimization,Query optimization,Stored procedures,Database migrations,ETL,Data warehousing,Data lakes,OLAP,OLTP,Vector databases,pgvector,Apache Iceberg,Delta Lake,Parquet',
  ],
  [
    'cloud and devops',
    'AWS,Amazon EC2,Amazon S3,AWS Lambda,AWS ECS,AWS EKS,AWS RDS,AWS CloudFormation,Azure,Azure Functions,Azure DevOps,Google Cloud Platform,Google Cloud Run,Google Kubernetes Engine,Cloud Functions,Docker,Kubernetes,Podman,Helm,Terraform,OpenTofu,Pulumi,Ansible,Puppet,Chef,Vagrant,GitHub Actions,GitLab CI, Jenkins,CircleCI,Argo CD,Flux CD,Prometheus,Grafana,Datadog,New Relic,OpenTelemetry,Jaeger,Zipkin,Nginx,Apache HTTP Server,Traefik,HAProxy,Linux,Ubuntu,Debian,Red Hat Enterprise Linux,Alpine Linux,Windows Server,Networking,Security groups,Load balancing,CDN,Cloudflare,Serverless,Infrastructure as Code,CI/CD,Site reliability engineering,Incident response,Observability',
  ],
  [
    'tools',
    'Git,GitHub,GitLab,Bitbucket,Subversion, Jira,Linear,YouTrack,Confluence,Notion,Slack,Microsoft Teams,Zoom,Postman,Insomnia,OpenAPI,Swagger,GraphQL Playground,Visual Studio Code,IntelliJ IDEA,WebStorm,PyCharm,Eclipse,Visual Studio,Neovim,Vim,Emacs,Figma,Adobe Photoshop,Adobe Illustrator,Canva,Microsoft Excel,Google Sheets,Power BI,Tableau,Looker,Metabase,Apache Superset,dbt,Airflow,Prefect,Dagster,Apache Spark,Apache Kafka,RabbitMQ,NATS,Redis Streams,Makefile,CMake,Gradle,Maven,npm,pnpm,Yarn,Bun,ESLint,Prettier,Jest,Vitest,Playwright,Cypress,JUnit,Pytest',
  ],
  [
    'soft and domain skills',
    'Communication,Written communication,Verbal communication,Presentation,Public speaking,Teamwork,Collaboration,Leadership,People management,Project management,Program management,Product management,Agile,Scrum,Kanban,Problem solving,Critical thinking,Analytical thinking,Decision making,Time management,Adaptability,Creativity,Attention to detail,Conflict resolution,Negotiation,Stakeholder management,Customer service,Customer success,Sales,Marketing,Digital marketing,SEO,Content marketing,Social media marketing,Email marketing,Accounting,Bookkeeping,Financial analysis,Budgeting,Data analysis,Data visualization,Research,Teaching,Mentoring,Coaching,Recruiting,Human resources,Operations,Supply chain,Procurement,Inventory management,Quality assurance,Software testing,Accessibility,User experience,User research,UX design,UI design,Graphic design,Copywriting,Technical writing,Documentation,Bengali,English,Localization,Translation,Compliance,Risk management,Healthcare,Education,Fintech,E-commerce,Logistics,Manufacturing,Customer relationship management,CRM,Salesforce,HubSpot,Interview preparation,Career planning,Resume writing,CV writing,Job search strategy,Networking,Professional branding,Personal branding,Business analysis,Requirements gathering',
  ],
];

export const SKILL_DICTIONARY: SkillEntry[] = groups.flatMap(([category, values]) =>
  values.split(',').map((raw) => {
    const name = raw.trim();
    const aliases: string[] =
      name === 'Node.js'
        ? ['NodeJS', 'Node']
        : name === '.NET'
          ? ['dotnet']
          : name === 'C++'
            ? ['cpp']
            : name === 'C#'
              ? ['C sharp']
              : name === 'Microsoft Excel'
                ? ['Excel']
                : name === 'Power BI'
                  ? ['PowerBI']
                  : name === 'Digital marketing'
                    ? ['digital marketing']
                    : [];
    return { name, category, aliases };
  }),
);

const normalize = (value: string) =>
  value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
function matches(text: string, term: string): boolean {
  const normalized = normalize(term);
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const caseSensitive =
    ['c', 'r', 'go', 'make', 'scala', 'swift', 'dart', 'rust', 'bash', 'apex'].includes(
      normalized,
    ) || normalized.length <= 2;
  const boundary = '(?<![\\p{L}\\p{N}])';
  const end = '(?![\\p{L}\\p{N}_.+#-])';
  const flags = caseSensitive ? 'u' : 'iu';
  const source = caseSensitive
    ? term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    : escaped;
  return new RegExp(`${boundary}${source}${end}`, flags).test(text);
}

export function extractSkills(text: string): string[] {
  const normalized = text.normalize('NFKC');
  const found = new Set<string>();
  for (const entry of SKILL_DICTIONARY) {
    if ([entry.name, ...entry.aliases].some((term) => matches(normalized, term)))
      found.add(entry.name);
  }
  return [...found];
}

export function skillGap(profileSkills: string[], jobText: string) {
  const required = extractSkills(jobText);
  const profile = new Set(profileSkills.flatMap((skill) => extractSkills(skill)));
  const matched = required.filter((skill) => profile.has(skill));
  const missing = required.filter((skill) => !profile.has(skill));
  return {
    required,
    matched,
    missing,
    profileSkillsNotInJob: [...profile].filter((skill) => !required.includes(skill)),
    coverage: required.length ? Math.round((matched.length / required.length) * 100) : 0,
  };
}
