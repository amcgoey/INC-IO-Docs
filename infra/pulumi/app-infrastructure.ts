import * as pulumi from "@pulumi/pulumi";
import * as gcp from "@pulumi/gcp";

const DRIVE_FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/;

function isValidDriveFileId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "null" || lower === "undefined") {
    return false;
  }
  return DRIVE_FILE_ID_PATTERN.test(trimmed);
}

function isValidMinInstances(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

function isValidNonBlankToken(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "null" || lower === "undefined") {
    return false;
  }
  return !/\s/.test(trimmed);
}

function isValidPickerEnv(value: string): value is "dev" | "prod" {
  return value === "dev" || value === "prod";
}

export interface AppInfrastructureArgs {
  /**
   * GCP Project ID. Defaults to GCP provider project.
   */
  projectId?: pulumi.Input<string>;

  /**
   * GCP Region for Artifact Registry and Cloud Run. Defaults to 'us-east4'.
   */
  region?: pulumi.Input<string>;

  /**
   * Artifact Registry repository ID/name. Defaults to 'inc-io-docs'.
   */
  repositoryName?: pulumi.Input<string>;

  /**
   * Cloud Run service name. Defaults to 'inc-io-docs-dev'.
   */
  serviceName?: pulumi.Input<string>;

  /**
   * Dedicated invoker Service Account accountId. Defaults to 'addon-invoker'.
   */
  invokerName?: pulumi.Input<string>;

  /**
   * Dedicated runtime Service Account accountId. Defaults to 'addon-runtime'.
   */
  runtimeAccountName?: pulumi.Input<string>;

  /**
   * Container image to deploy on Cloud Run. Defaults to a standard hello/placeholder image or registry image.
   */
  image?: pulumi.Input<string>;

  /**
   * Port on which the container listens. Defaults to 8080.
   */
  port?: pulumi.Input<number>;

  /**
   * Maximum concurrent requests per Cloud Run instance. Defaults to 4 to bound peak PDF heap usage.
   */
  maxInstanceRequestConcurrency?: pulumi.Input<number>;

  /**
   * Minimum number of warm Cloud Run instances to retain. Defaults to 0 (scale-to-zero).
   */
  minInstances?: pulumi.Input<number>;

  /**
   * Confidential Drive file ID for the Submittal Cover Sheet template.
   * Injected as SUBMITTAL_COVER_SHEET_TEMPLATE_ID on Cloud Run when configured.
   */
  submittalCoverSheetTemplateId?: pulumi.Input<string | undefined>;

  /**
   * Non-secret Google Workspace Add-on OAuth 2.0 Client ID used to verify userIdToken.
   * Injected as WORKSPACE_ADDON_OAUTH_CLIENT_ID on Cloud Run when configured.
   */
  workspaceAddonOauthClientId?: pulumi.Input<string | undefined>;

  /**
   * Cloud Run service name for the public static Picker service.
   * Defaults to `${name}-picker`.
   */
  pickerServiceName?: pulumi.Input<string>;

  /**
   * Deployment environment for the Picker service ('dev' | 'prod'). Defaults to 'dev'.
   */
  pickerEnv?: pulumi.Input<"dev" | "prod">;

  /**
   * Container image for the public static Picker Cloud Run service.
   * Defaults to a standard placeholder image for component unit tests.
   */
  pickerImage?: pulumi.Input<string>;

  /**
   * OAuth 2.0 Client ID for the browser Picker client.
   * Injected as PICKER_OAUTH_CLIENT_ID on the Picker Cloud Run service when configured.
   */
  pickerOauthClientId?: pulumi.Input<string | undefined>;

  /**
   * Google Picker API key for the browser Picker client.
   * Injected as PICKER_API_KEY on the Picker Cloud Run service when configured.
   */
  pickerApiKey?: pulumi.Input<string | undefined>;
}

export class AppInfrastructure extends pulumi.ComponentResource {
  public readonly repository: gcp.artifactregistry.Repository;
  public readonly pickerService: gcp.cloudrunv2.Service;
  public readonly service: gcp.cloudrunv2.Service;
  public readonly invokerServiceAccount: gcp.serviceaccount.Account;
  public readonly runtimeServiceAccount: gcp.serviceaccount.Account;
  public readonly invokerIamMember: gcp.cloudrunv2.ServiceIamMember;
  public readonly workspaceIamMember: gcp.cloudrunv2.ServiceIamMember;

  public readonly repositoryUrl: pulumi.Output<string>;
  public readonly serviceUrl: pulumi.Output<string>;
  public readonly pickerUrl: pulumi.Output<string>;
  public readonly invokerServiceAccountEmail: pulumi.Output<string>;

  constructor(name: string, args: AppInfrastructureArgs = {}, opts?: pulumi.ComponentResourceOptions) {
    const gcpConfig = new pulumi.Config("gcp");
    const projectId = args.projectId ?? gcpConfig.require("project");

    super("custom:app:AppInfrastructure", name, {}, opts);

    const region = args.region ?? gcpConfig.get("region") ?? "us-east4";
    const repositoryName = args.repositoryName ?? "inc-io-docs";
    const serviceName = args.serviceName ?? name;
    const invokerName = args.invokerName ?? "addon-invoker";
    const runtimeAccountName = args.runtimeAccountName ?? "addon-runtime";
    const port = args.port ?? 8080;
    const image = args.image ?? "us-docker.pkg.dev/cloudrun/container/hello";
    const maxInstanceRequestConcurrency = args.maxInstanceRequestConcurrency ?? 4;
    const minInstances = args.minInstances ?? 0;
    const pickerServiceName = args.pickerServiceName ?? `${name}-picker`;
    const pickerEnvInput = args.pickerEnv ?? "dev";
    const pickerImage = args.pickerImage ?? "us-docker.pkg.dev/cloudrun/container/hello";

    if (typeof args.minInstances === "number" && !isValidMinInstances(args.minInstances)) {
      throw new Error("Invalid minInstances: must be a non-negative integer.");
    }

    if (typeof args.submittalCoverSheetTemplateId === "string") {
      if (!isValidDriveFileId(args.submittalCoverSheetTemplateId)) {
        throw new Error(
          "Invalid submittalCoverSheetTemplateId: must be a valid Google Drive file ID (non-empty, not null/undefined)."
        );
      }
    }

    if (typeof args.workspaceAddonOauthClientId === "string") {
      if (!isValidNonBlankToken(args.workspaceAddonOauthClientId)) {
        throw new Error(
          "Invalid workspaceAddonOauthClientId: must be a non-empty OAuth client ID (not null/undefined)."
        );
      }
    }

    if (typeof args.pickerEnv === "string" && !isValidPickerEnv(args.pickerEnv)) {
      throw new Error("Invalid pickerEnv: must be 'dev' or 'prod'.");
    }

    if (typeof args.pickerOauthClientId === "string") {
      if (!isValidNonBlankToken(args.pickerOauthClientId)) {
        throw new Error(
          "Invalid pickerOauthClientId: must be a non-empty OAuth client ID (not null/undefined)."
        );
      }
    }

    if (typeof args.pickerApiKey === "string") {
      if (!isValidNonBlankToken(args.pickerApiKey)) {
        throw new Error(
          "Invalid pickerApiKey: must be a non-empty API key (not null/undefined)."
        );
      }
    }

    const validatedPickerEnv = pulumi.output(pickerEnvInput).apply((env) => {
      if (!isValidPickerEnv(env)) {
        throw new Error("Invalid pickerEnv: must be 'dev' or 'prod'.");
      }
      return env;
    });

    // 1. Enable required GCP APIs
    const requiredApis = [
      "artifactregistry.googleapis.com",
      "run.googleapis.com",
      "compute.googleapis.com",
      "drive.googleapis.com",
      "appsmarket.googleapis.com",
      "gsuiteaddons.googleapis.com",
      "gmail.googleapis.com",
      "docs.googleapis.com",
      "sheets.googleapis.com",
      "picker.googleapis.com",
    ];

    const enabledApis = requiredApis.map(
      (api) =>
        new gcp.projects.Service(
          `${name}-${api.split(".")[0]}-api`,
          {
            service: api,
            disableOnDestroy: false,
            project: projectId,
          },
          { parent: this }
        )
    );

    // 2. Artifact Registry Docker Repository
    const repository = new gcp.artifactregistry.Repository(
      `${name}-repo`,
      {
        repositoryId: repositoryName,
        format: "DOCKER",
        location: region,
        project: projectId,
        description: "Docker repository for INC-IO-Docs application",
      },
      { parent: this, dependsOn: enabledApis }
    );

    // 3. Dedicated Workspace Add-on Invoker Service Account
    const invokerServiceAccount = new gcp.serviceaccount.Account(
      `${name}-invoker-sa`,
      {
        accountId: invokerName,
        displayName: "Dedicated Cloud Run Invoker for Workspace Add-on",
        project: projectId,
      },
      { parent: this }
    );

    // 4. Zero-Privilege Cloud Run Runtime Service Account
    const runtimeServiceAccount = new gcp.serviceaccount.Account(
      `${name}-runtime-sa`,
      {
        accountId: runtimeAccountName,
        displayName: "Zero-Privilege Cloud Run Runtime Service Account",
        project: projectId,
      },
      { parent: this }
    );

    // 5. Dynamic Project Number Resolution (evaluated before Picker and Addon services)
    const project = gcp.organizations.getProjectOutput(
      { projectId },
      { parent: this, dependsOn: enabledApis }
    );

    // 6. Public Static Picker Cloud Run Service (unauthenticated static assets)
    const pickerService = new gcp.cloudrunv2.Service(
      `${name}-picker-service`,
      {
        name: pickerServiceName,
        location: region,
        project: projectId,
        ingress: "INGRESS_TRAFFIC_ALL",
        invokerIamDisabled: true,
        template: {
          serviceAccount: runtimeServiceAccount.email,
          maxInstanceRequestConcurrency: 80,
          scaling: {
            minInstanceCount: 0,
            maxInstanceCount: 3,
          },
          containers: [
            {
              image: pickerImage,
              ports: {
                containerPort: 8080,
              },
              resources: {
                cpuIdle: true,
                limits: {
                  memory: "256Mi",
                  cpu: "1",
                },
              },
              envs: pulumi
                .all([
                  project.number,
                  validatedPickerEnv,
                  pulumi.output(args.pickerOauthClientId),
                  pulumi.output(args.pickerApiKey),
                ])
                .apply(([projectNumber, pickerEnv, pickerOauthClientId, pickerApiKey]) => {
                  const pickerEnvs = [
                    {
                      name: "PICKER_APP_ID",
                      value: projectNumber,
                    },
                    {
                      name: "PICKER_ENV",
                      value: pickerEnv,
                    },
                  ];
                  if (pickerOauthClientId !== undefined) {
                    const normalizedClientId = pickerOauthClientId.trim();
                    if (!isValidNonBlankToken(normalizedClientId)) {
                      throw new Error(
                        "Invalid pickerOauthClientId: must be a non-empty OAuth client ID (not null/undefined)."
                      );
                    }
                    pickerEnvs.push({
                      name: "PICKER_OAUTH_CLIENT_ID",
                      value: normalizedClientId,
                    });
                  }
                  if (pickerApiKey !== undefined) {
                    const normalizedApiKey = pickerApiKey.trim();
                    if (!isValidNonBlankToken(normalizedApiKey)) {
                      throw new Error(
                        "Invalid pickerApiKey: must be a non-empty API key (not null/undefined)."
                      );
                    }
                    pickerEnvs.push({
                      name: "PICKER_API_KEY",
                      value: normalizedApiKey,
                    });
                  }
                  return pickerEnvs;
                }),
            },
          ],
        },
      },
      { parent: this, dependsOn: enabledApis }
    );

    // 7. Private Cloud Run Service (IAM-protected)
    const service = new gcp.cloudrunv2.Service(
      `${name}-service`,
      {
        name: serviceName,
        location: region,
        project: projectId,
        ingress: "INGRESS_TRAFFIC_ALL",
        template: {
          serviceAccount: runtimeServiceAccount.email,
          maxInstanceRequestConcurrency,
          scaling: {
            minInstanceCount: pulumi.output(minInstances).apply((count) => {
              if (!isValidMinInstances(count)) {
                throw new Error("Invalid minInstances: must be a non-negative integer.");
              }
              return count;
            }),
          },
          containers: [
            {
              image: image,
              ports: {
                containerPort: port,
              },
              resources: {
                limits: {
                  memory: "4Gi",
                  cpu: "2",
                },
              },
              envs: pulumi
                .all([
                  pulumi.output(args.submittalCoverSheetTemplateId),
                  pulumi.output(args.workspaceAddonOauthClientId),
                  pickerService.uri,
                  validatedPickerEnv,
                ])
                .apply(([templateId, oauthClientId, pickerUrl, pickerEnv]) => {
                  const baseEnvs = [
                    {
                      name: "NODE_ENV",
                      value: "production",
                    },
                    {
                      name: "NODE_OPTIONS",
                      value: "--max-old-space-size=3584",
                    },
                    {
                      name: "SKIP_SPACE_VALIDATION",
                      value: "true",
                    },
                    {
                      name: "PICKER_URL",
                      value: pickerUrl,
                    },
                    {
                      name: "PICKER_ENV",
                      value: pickerEnv,
                    },
                  ];
                  if (templateId !== undefined) {
                    const normalizedTemplateId = templateId.trim();
                    if (!isValidDriveFileId(normalizedTemplateId)) {
                      throw new Error(
                        "Invalid submittalCoverSheetTemplateId: must be a valid Google Drive file ID (non-empty, not null/undefined)."
                      );
                    }
                    baseEnvs.push({
                      name: "SUBMITTAL_COVER_SHEET_TEMPLATE_ID",
                      value: normalizedTemplateId,
                    });
                  }
                  if (oauthClientId !== undefined) {
                    const normalizedOauthClientId = oauthClientId.trim();
                    if (!isValidNonBlankToken(normalizedOauthClientId)) {
                      throw new Error(
                        "Invalid workspaceAddonOauthClientId: must be a non-empty OAuth client ID (not null/undefined)."
                      );
                    }
                    baseEnvs.push({
                      name: "WORKSPACE_ADDON_OAUTH_CLIENT_ID",
                      value: normalizedOauthClientId,
                    });
                  }
                  return baseEnvs;
                }),
            },
          ],
        },
      },
      { parent: this, dependsOn: enabledApis }
    );

    // 8. Dedicated IAM Binding: Grant roles/run.invoker to the invoker Service Account ONLY
    const invokerIamMember = new gcp.cloudrunv2.ServiceIamMember(
      `${name}-invoker-iam`,
      {
        name: service.name,
        location: service.location,
        project: projectId,
        role: "roles/run.invoker",
        member: pulumi.interpolate`serviceAccount:${invokerServiceAccount.email}`,
      },
      { parent: this }
    );

    // 9. Workspace Add-ons Service Identity
    const workspaceServiceIdentity = new gcp.projects.ServiceIdentity(
      `${name}-workspace-sa-identity`,
      {
        service: "gsuiteaddons.googleapis.com",
        project: projectId,
      },
      { parent: this, dependsOn: enabledApis }
    );

    // 10. Grant roles/run.invoker to the Google Workspace Add-ons system service agent
    const workspaceIamMember = new gcp.cloudrunv2.ServiceIamMember(
      `${name}-workspace-iam`,
      {
        name: service.name,
        location: service.location,
        project: projectId,
        role: "roles/run.invoker",
        member: pulumi.interpolate`serviceAccount:service-${project.number}@gcp-sa-gsuiteaddons.iam.gserviceaccount.com`,
      },
      { parent: this, dependsOn: workspaceServiceIdentity }
    );

    this.repository = repository;
    this.pickerService = pickerService;
    this.service = service;
    this.invokerServiceAccount = invokerServiceAccount;
    this.runtimeServiceAccount = runtimeServiceAccount;
    this.invokerIamMember = invokerIamMember;
    this.workspaceIamMember = workspaceIamMember;

    this.repositoryUrl = pulumi.interpolate`${region}-docker.pkg.dev/${projectId}/${repository.repositoryId}`;
    this.serviceUrl = service.uri;
    this.pickerUrl = pickerService.uri;
    this.invokerServiceAccountEmail = invokerServiceAccount.email;

    this.registerOutputs({
      repositoryUrl: this.repositoryUrl,
      serviceUrl: this.serviceUrl,
      pickerUrl: this.pickerUrl,
      invokerServiceAccountEmail: this.invokerServiceAccountEmail,
    });
  }
}
