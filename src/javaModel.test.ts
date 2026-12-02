import { describe, expect, test } from "bun:test";
import {
  aggregateRelationships,
  analyzeJavaSources,
  filterJavaModel,
  focusJavaModel,
  toMermaidDiagram,
} from "./javaModel.ts";

describe("analyzeJavaSources", () => {
  test("finds project-local inheritance, implementations, and field associations", () => {
    const model = analyzeJavaSources([
      {
        path: "Service.java",
        content: `package app;
import api.Executable;
import domain.Parent;
import domain.Repository;
import domain.Entity;
public class Service extends Parent implements Executable {
  private Repository repository;
  private java.util.List<Entity> entities;
}`,
      },
      {
        path: "Domain.java",
        content: `package domain;
public class Parent { private Entity entity; }
class Entity {}
class Repository {}`,
      },
      {
        path: "Executable.java",
        content: "package api; public interface Executable {}",
      },
    ]);

    expect(model.failedFiles).toEqual([]);
    expect(model.types.map(type => type.qualifiedName)).toEqual([
      "api.Executable",
      "app.Service",
      "domain.Entity",
      "domain.Parent",
      "domain.Repository",
    ]);
    expect(model.relationships).toEqual(expect.arrayContaining([
      { source: "app.Service", target: "domain.Parent", kind: "extends" },
      { source: "app.Service", target: "api.Executable", kind: "implements" },
      { source: "app.Service", target: "domain.Repository", kind: "association", label: "repository" },
      { source: "app.Service", target: "domain.Entity", kind: "association", label: "entities" },
      { source: "domain.Parent", target: "domain.Entity", kind: "association", label: "entity" },
    ]));

    const focusedModel = focusJavaModel(model, "Service.java");
    expect(focusedModel.types.map(type => type.qualifiedName)).toEqual([
      "api.Executable",
      "app.Service",
      "domain.Entity",
      "domain.Parent",
      "domain.Repository",
    ]);
    expect(focusedModel.relationships).toEqual(expect.arrayContaining([
      { source: "app.Service", target: "domain.Parent", kind: "extends" },
      { source: "app.Service", target: "api.Executable", kind: "implements" },
    ]));
    expect(focusedModel.relationships).not.toEqual(expect.arrayContaining([
      { source: "domain.Parent", target: "domain.Entity", kind: "association", label: "entity" },
    ]));
  });

  test("keeps successfully parsed files when another file is invalid", () => {
    const model = analyzeJavaSources([
      { path: "Broken.java", content: "class Broken {" },
      { path: "Valid.java", content: "package ok; public class Valid {}" },
    ]);

    expect(model.types.map(type => type.qualifiedName)).toEqual(["ok.Valid"]);
    expect(model.failedFiles).toEqual(["Broken.java"]);
    expect(model.parsedFiles).toBe(1);
  });

  test("aggregates parallel associations and filters by package, kind, and isolation", () => {
    const model = analyzeJavaSources([
      {
        path: "OrderService.java",
        content: `package app;
import domain.Order;
public class OrderService {
  private Order primary;
  private Order secondary;
  private Order fallback;
}`,
      },
      {
        path: "Order.java",
        content: "package domain; public class Order {}",
      },
      {
        path: "Orphan.java",
        content: "package util; public class Orphan {}",
      },
    ]);

    const aggregated = aggregateRelationships(model.relationships);
    expect(aggregated).toEqual([
      {
        source: "app.OrderService",
        target: "domain.Order",
        kind: "association",
        labels: ["primary", "secondary", "fallback"],
      },
    ]);

    const withoutAssociations = filterJavaModel(model, {
      showAssociations: false,
      showDependencies: false,
      hideIsolated: true,
      selectedPackage: "",
    });
    expect(withoutAssociations.types).toEqual([]);
    expect(withoutAssociations.relationships).toEqual([]);

    const appOnly = filterJavaModel(model, {
      showAssociations: true,
      showDependencies: false,
      hideIsolated: false,
      selectedPackage: "app",
    });
    expect(appOnly.types.map(t => t.qualifiedName)).toEqual(["app.OrderService", "domain.Order"]);
  });

  test("supports enum, record, annotation, visibilities, multi-generics, wildcard imports, dependencies, and Mermaid", () => {
    const model = analyzeJavaSources([
      {
        path: "Controller.java",
        content: `package web;
import domain.*;
import java.util.Map;
public class Controller {
  public Status status;
  protected int retries;
  String tag;
  private Map<UserId, OrderDto> cache;
  public Controller(AuditLog log) {}
  public OrderDto getOrder(UserId id) { return null; }
}`,
      },
      {
        path: "Domain.java",
        content: `package domain;
public enum Status { OPEN, CLOSED; }
public record OrderDto(UserId owner) {}
public class UserId {}
public class AuditLog {}
public @interface Audited {}`,
      },
      {
        path: "Conflict.java",
        content: "package other; public class UserId {}",
      },
    ]);

    expect(model.types.map(t => [t.qualifiedName, t.kind])).toEqual([
      ["domain.Audited", "annotation"],
      ["domain.AuditLog", "class"],
      ["domain.OrderDto", "record"],
      ["domain.Status", "enum"],
      ["domain.UserId", "class"],
      ["other.UserId", "class"],
      ["web.Controller", "class"],
    ]);

    const controller = model.types.find(t => t.id === "web.Controller")!;
    expect(controller.fields.map(f => `${f.visibility}${f.name}`)).toEqual([
      "+status",
      "#retries",
      "~tag",
      "-cache",
    ]);

    expect(model.relationships).toEqual(expect.arrayContaining([
      { source: "web.Controller", target: "domain.Status", kind: "association", label: "status" },
      { source: "web.Controller", target: "domain.UserId", kind: "association", label: "cache" },
      { source: "web.Controller", target: "domain.OrderDto", kind: "association", label: "cache" },
      { source: "domain.OrderDto", target: "domain.UserId", kind: "association", label: "owner" },
      { source: "web.Controller", target: "domain.AuditLog", kind: "dependency" },
      { source: "web.Controller", target: "domain.OrderDto", kind: "dependency" },
    ]));

    const noDeps = filterJavaModel(model, {
      showAssociations: true,
      showDependencies: false,
      hideIsolated: false,
      selectedPackage: "",
    });
    expect(noDeps.relationships.some(r => r.kind === "dependency")).toBe(false);

    const mermaid = toMermaidDiagram(noDeps.types, aggregateRelationships(noDeps.relationships));
    expect(mermaid).toContain("classDiagram");
    expect(mermaid).toContain("<<record>>");
    expect(mermaid).toContain("<<enum>>");
    expect(mermaid).toContain("web_Controller --> domain_OrderDto : cache");
    expect(mermaid).toContain("+getOrder(UserId id) OrderDto");

    expect(controller.methods).toEqual([
      {
        name: "Controller",
        returnType: "",
        parameters: [{ name: "log", type: "AuditLog" }],
        visibility: "+",
        isConstructor: true,
      },
      {
        name: "getOrder",
        returnType: "OrderDto",
        parameters: [{ name: "id", type: "UserId" }],
        visibility: "+",
      },
    ]);
  });

  test("extracts interface methods, default methods, and varargs signatures", () => {
    const model = analyzeJavaSources([
      {
        path: "Repo.java",
        content: `package repo;
public interface Repo {
  void save(String id, int... flags);
  default boolean exists(String id) { return false; }
}`,
      },
    ]);

    const repo = model.types[0];
    expect(repo.methods).toEqual([
      {
        name: "save",
        returnType: "void",
        parameters: [
          { name: "id", type: "String" },
          { name: "flags", type: "int..." },
        ],
        visibility: "+",
      },
      {
        name: "exists",
        returnType: "boolean",
        parameters: [{ name: "id", type: "String" }],
        visibility: "+",
      },
    ]);
  });
});
