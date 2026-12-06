import * as pulumi from "@pulumi/pulumi";
import { AppInfrastructure } from "./app-infrastructure";

const infraConfig = new pulumi.Config("inc-io-docs-infra");

const infra = new AppInfrastructure("app-infra", {
  repositoryName: infraConfig.get("repositoryName"),
  serviceName: infraConfig.get("serviceName"),
  invokerName: infraConfig.get("invokerName"),
  runtimeAccountName: infraConfig.get("runtimeAccountName"),
  image: infraConfig.get("image"),
  port: infraConfig.getNumber("port"),
  minInstances: infraConfig.getNumber("minInstances"),
  pickerServiceName: infraConfig.get("pickerServiceName"),
  pickerEnv: infraConfig.get("pickerEnv") as "dev" | "prod" | undefined,
  pickerImage: infraConfig.get("pickerImage"),
  submittalCoverSheetTemplateId: infraConfig.requireSecret("submittalCoverSheetTemplateId"),
  workspaceAddonOauthClientId: infraConfig.require("workspaceAddonOauthClientId"),
  pickerOauthClientId: infraConfig.require("pickerOauthClientId"),
  pickerApiKey: infraConfig.requireSecret("pickerApiKey"),
});

export const repositoryUrl = infra.repositoryUrl;
export const serviceUrl = infra.serviceUrl;
export const pickerUrl = infra.pickerUrl;
export const invokerServiceAccountEmail = infra.invokerServiceAccountEmail;
