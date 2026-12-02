import { parse, type CstElement, type CstNode, type IToken } from "java-parser";
import { resolve } from "node:path";

export type JavaTypeKind = "class" | "interface" | "enum" | "record" | "annotation";
export type RelationshipKind = "extends" | "implements" | "association" | "dependency";
export type FieldVisibility = "+" | "-" | "#" | "~";

export interface JavaField {
  name: string;
  type: string;
  visibility: FieldVisibility;
}

export interface JavaMethodParameter {
  name: string;
  type: string;
}

export interface JavaMethod {
  name: string;
  returnType: string;
  parameters: JavaMethodParameter[];
  visibility: FieldVisibility;
  isConstructor?: boolean;
}

export interface JavaType {
  id: string;
  name: string;
  qualifiedName: string;
  packageName: string;
  sourcePath: string;
  kind: JavaTypeKind;
  fields: JavaField[];
  methods: JavaMethod[];
  referencedTypes: string[];
}

export interface JavaRelationship {
  source: string;
  target: string;
  kind: RelationshipKind;
  label?: string;
}

export interface AggregatedRelationship {
  source: string;
  target: string;
  kind: RelationshipKind;
  labels: string[];
}

export interface DiagramFilterOptions {
  showAssociations: boolean;
  showDependencies: boolean;
  showMethods: boolean;
  hideIsolated: boolean;
  selectedPackage: string;
  groupByPackage: boolean;
}

export interface JavaModel {
  types: JavaType[];
  relationships: JavaRelationship[];
  parsedFiles: number;
  failedFiles: string[];
}

export interface JavaSourceFile {
  path: string;
  content: string;
}

interface SourceMetadata {
  packagePath: string;
  imports: Map<string, string>;
  wildcardImports: string[];
}

function isCstNode(element: CstElement): element is CstElement & CstNode {
  return typeof element === "object" && element !== null && "children" in element;
}

function isCstToken(element: CstElement): element is CstElement & IToken {
  return typeof element === "object" && element !== null && "tokenType" in element;
}

function childNodes(node: CstNode, name: string): CstNode[] {
  return (node.children[name] ?? []).filter(isCstNode);
}

function childTokens(node: CstNode, name: string): IToken[] {
  return (node.children[name] ?? []).filter(isCstToken);
}

function descendants(node: CstNode, name: string): CstNode[] {
  const found: CstNode[] = [];
  for (const elements of Object.values(node.children)) {
    for (const element of elements) {
      if (!isCstNode(element)) {
        continue;
      }
      if (element.name === name) {
        found.push(element);
      }
      found.push(...descendants(element, name));
    }
  }
  return found;
}

function identifiers(node: CstNode): string[] {
  const names: string[] = [];
  for (const elements of Object.values(node.children)) {
    for (const element of elements) {
      if (isCstNode(element)) {
        names.push(...identifiers(element));
      } else if (isCstToken(element) && element.tokenType.name === "Identifier") {
        names.push(element.image);
      }
    }
  }
  return names;
}

function tokens(node: CstNode): IToken[] {
  const found: IToken[] = [];
  for (const elements of Object.values(node.children)) {
    for (const element of elements) {
      if (isCstNode(element)) {
        found.push(...tokens(element));
      } else if (isCstToken(element)) {
        found.push(element);
      }
    }
  }
  return found;
}

function packageName(root: CstNode): string {
  const declaration = descendants(root, "packageDeclaration")[0];
  return declaration ? childTokens(declaration, "Identifier").map(token => token.image).join(".") : "";
}

function parseImports(root: CstNode): { imports: Map<string, string>; wildcardImports: string[] } {
  const imports = new Map<string, string>();
  const wildcardImports: string[] = [];
  for (const declaration of descendants(root, "importDeclaration")) {
    const importTokens = tokens(declaration);
    if (importTokens.some(token => token.tokenType.name === "Static")) {
      continue;
    }
    const imported = identifiers(declaration).join(".");
    if (!imported) {
      continue;
    }
    if (importTokens.some(token => token.tokenType.name === "Star" || token.image === "*")) {
      if (!wildcardImports.includes(imported)) {
        wildcardImports.push(imported);
      }
    } else {
      imports.set(imported.split(".").at(-1)!, imported);
    }
  }
  return { imports, wildcardImports };
}

function typeName(node: CstNode): string | undefined {
  const identifier = descendants(node, "typeIdentifier")[0];
  return identifier ? childTokens(identifier, "Identifier")[0]?.image : undefined;
}

function declarationInfo(node: CstNode): { kind: JavaTypeKind; name: string } | undefined {
  const kindByNodeName: Record<string, JavaTypeKind | undefined> = {
    normalClassDeclaration: "class",
    normalInterfaceDeclaration: "interface",
    enumDeclaration: "enum",
    recordDeclaration: "record",
    annotationInterfaceDeclaration: "annotation",
  };
  const kind = kindByNodeName[node.name];
  if (!kind) {
    return undefined;
  }
  const name = typeName(node);
  return name ? { kind, name } : undefined;
}

function sliceTypeText(typeNode: CstNode | undefined, source: string): string {
  return typeNode
    ? source.slice(typeNode.location.startOffset, typeNode.location.endOffset + 1).replace(/\s+/g, " ").trim()
    : "";
}

function memberVisibility(
  node: CstNode,
  modifierNames: string[],
  defaultVisibility: FieldVisibility,
): FieldVisibility {
  for (const modifierName of modifierNames) {
    for (const modifier of childNodes(node, modifierName)) {
      for (const token of tokens(modifier)) {
        if (token.tokenType.name === "Public") return "+";
        if (token.tokenType.name === "Protected") return "#";
        if (token.tokenType.name === "Private") return "-";
      }
    }
  }
  return defaultVisibility;
}

function memberBodyDeclarations(node: CstNode): CstNode[] {
  const classBody = childNodes(node, "classBody")[0];
  if (classBody) {
    return childNodes(classBody, "classBodyDeclaration");
  }
  const interfaceBody = childNodes(node, "interfaceBody")[0];
  if (interfaceBody) {
    return childNodes(interfaceBody, "interfaceMemberDeclaration");
  }
  const enumBody = childNodes(node, "enumBody")[0];
  if (enumBody) {
    const bodyDecls = childNodes(enumBody, "enumBodyDeclarations")[0];
    return bodyDecls ? childNodes(bodyDecls, "classBodyDeclaration") : [];
  }
  const recordBody = childNodes(node, "recordBody")[0];
  if (recordBody) {
    return childNodes(recordBody, "classBodyDeclaration");
  }
  const annotationBody = childNodes(node, "annotationInterfaceBody")[0];
  if (annotationBody) {
    return childNodes(annotationBody, "annotationInterfaceMemberDeclaration");
  }
  return [];
}

function fieldDeclarations(node: CstNode, source: string): JavaField[] {
  const fields: JavaField[] = [];

  // Record components act as fields on record types
  const recordHeader = childNodes(node, "recordHeader")[0];
  if (recordHeader) {
    for (const component of descendants(recordHeader, "recordComponent")) {
      const typeNode = childNodes(component, "unannType")[0];
      const type = sliceTypeText(typeNode, source);
      const name = childTokens(component, "Identifier")[0]?.image;
      if (name) {
        fields.push({ name, type, visibility: "-" });
      }
    }
  }

  for (const member of memberBodyDeclarations(node)) {
    const memberDeclaration = childNodes(member, "classMemberDeclaration")[0] ?? member;
    const field = childNodes(memberDeclaration, "fieldDeclaration")[0];
    const constant = childNodes(memberDeclaration, "constantDeclaration")[0];
    const target = field ?? constant;
    if (!target) {
      continue;
    }
    const typeNode = childNodes(target, "unannType")[0] ?? childNodes(target, "unannClassOrInterfaceType")[0];
    const type = sliceTypeText(typeNode, source);
    const visibility = memberVisibility(target, ["fieldModifier", "constantModifier"], constant ? "+" : "~");
    const names = descendants(target, "variableDeclaratorId")
      .map(declarator => childTokens(declarator, "Identifier")[0]?.image)
      .filter((name): name is string => Boolean(name));
    for (const name of names) {
      fields.push({ name, type, visibility });
    }
  }
  return fields;
}

function extractParameters(declarator: CstNode, source: string): JavaMethodParameter[] {
  const paramList = childNodes(declarator, "formalParameterList")[0];
  if (!paramList) {
    return [];
  }
  const parameters: JavaMethodParameter[] = [];
  for (const param of childNodes(paramList, "formalParameter")) {
    const regular = childNodes(param, "variableParaRegularParameter")[0];
    if (regular) {
      const type = sliceTypeText(childNodes(regular, "unannType")[0], source);
      const idNode = childNodes(regular, "variableDeclaratorId")[0];
      const name = idNode ? childTokens(idNode, "Identifier")[0]?.image ?? "" : "";
      if (type) parameters.push({ name, type });
      continue;
    }
    const varargs = childNodes(param, "variableArityParameter")[0];
    if (varargs) {
      const baseType = sliceTypeText(childNodes(varargs, "unannType")[0], source);
      const name = childTokens(varargs, "Identifier")[0]?.image ?? "";
      if (baseType) parameters.push({ name, type: `${baseType}...` });
    }
  }
  return parameters;
}

function methodDeclarations(node: CstNode, source: string): JavaMethod[] {
  const methods: JavaMethod[] = [];
  const isInterface = node.name === "normalInterfaceDeclaration" || node.name === "annotationInterfaceDeclaration";

  for (const member of memberBodyDeclarations(node)) {
    const constructorDecl = childNodes(member, "constructorDeclaration")[0];
    if (constructorDecl) {
      const declarator = childNodes(constructorDecl, "constructorDeclarator")[0];
      const simpleType = declarator ? childNodes(declarator, "simpleTypeName")[0] : undefined;
      const name = simpleType ? typeName(simpleType) : undefined;
      if (declarator && name) {
        methods.push({
          name,
          returnType: "",
          parameters: extractParameters(declarator, source),
          visibility: memberVisibility(constructorDecl, ["constructorModifier"], "~"),
          isConstructor: true,
        });
      }
      continue;
    }

    const annotationElement = childNodes(member, "annotationInterfaceElementDeclaration")[0];
    if (annotationElement) {
      const type = sliceTypeText(childNodes(annotationElement, "unannType")[0], source);
      const name = childTokens(annotationElement, "Identifier")[0]?.image;
      if (name) {
        methods.push({
          name,
          returnType: type,
          parameters: [],
          visibility: "+",
        });
      }
      continue;
    }

    const memberDeclaration = childNodes(member, "classMemberDeclaration")[0] ?? member;
    const methodDecl = childNodes(memberDeclaration, "methodDeclaration")[0]
      ?? childNodes(memberDeclaration, "interfaceMethodDeclaration")[0];
    if (!methodDecl) {
      continue;
    }
    const header = childNodes(methodDecl, "methodHeader")[0];
    const declarator = header ? childNodes(header, "methodDeclarator")[0] : undefined;
    const name = declarator ? childTokens(declarator, "Identifier")[0]?.image : undefined;
    if (!header || !declarator || !name) {
      continue;
    }
    const result = childNodes(header, "result")[0];
    const returnTypeNode = result ? childNodes(result, "unannType")[0] : undefined;
    const returnType = returnTypeNode
      ? sliceTypeText(returnTypeNode, source)
      : result && childTokens(result, "Void").length > 0 ? "void" : "";
    const visibility = memberVisibility(
      methodDecl,
      ["methodModifier", "interfaceMethodModifier"],
      isInterface ? "+" : "~",
    );
    methods.push({
      name,
      returnType,
      parameters: extractParameters(declarator, source),
      visibility,
    });
  }
  return methods;
}

function directClassTypeName(node: CstNode): string | undefined {
  const classType = descendants(node, "classType")[0];
  return classType ? childTokens(classType, "Identifier").map(token => token.image).join(".") : undefined;
}

function implementedTypeNames(node: CstNode): string[] {
  return descendants(node, "interfaceType")
    .map(type => directClassTypeName(type))
    .filter((name): name is string => Boolean(name));
}

function extractDeclarations(
  root: CstNode,
  source: string,
  packagePath: string,
  sourcePath: string,
): JavaType[] {
  const types: JavaType[] = [];

  function visit(node: CstNode, parentName?: string): void {
    const declaration = declarationInfo(node);
    const name = declaration?.name;
    const qualifiedName = name
      ? [packagePath, parentName, name].filter(Boolean).join(".")
      : parentName;

    if (declaration && qualifiedName) {
      const methods = methodDeclarations(node, source);
      const referencedTypes = methods.flatMap(method => [
        ...(method.returnType && method.returnType !== "void" ? [method.returnType] : []),
        ...method.parameters.map(param => param.type),
      ]);
      types.push({
        id: qualifiedName,
        name: [parentName?.split(".").at(-1), name].filter(Boolean).join("."),
        qualifiedName,
        packageName: packagePath,
        sourcePath,
        kind: declaration.kind,
        fields: fieldDeclarations(node, source),
        methods,
        referencedTypes,
      });
    }

    for (const elements of Object.values(node.children)) {
      for (const element of elements) {
        if (isCstNode(element)) {
          visit(element, declaration ? qualifiedName : parentName);
        }
      }
    }
  }

  visit(root);
  return types;
}

function extractTypeIdentifiers(type: string): string[] {
  return type.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) ?? [];
}

function resolveType(
  name: string,
  metadata: SourceMetadata,
  byQualifiedName: Map<string, JavaType>,
  bySimpleName: Map<string, JavaType[]>,
): JavaType | undefined {
  const direct = byQualifiedName.get(name);
  if (direct) {
    return direct;
  }
  if (name.includes(".")) {
    const samePackage = byQualifiedName.get([metadata.packagePath, name].filter(Boolean).join("."));
    if (samePackage) {
      return samePackage;
    }
    const suffixMatches = [...byQualifiedName.values()].filter(type => type.qualifiedName.endsWith(`.${name}`));
    return suffixMatches.length === 1 ? suffixMatches[0] : undefined;
  }
  const imported = metadata.imports.get(name);
  if (imported) {
    const importedType = byQualifiedName.get(imported);
    if (importedType) {
      return importedType;
    }
  }
  const samePackage = byQualifiedName.get([metadata.packagePath, name].filter(Boolean).join("."));
  if (samePackage) {
    return samePackage;
  }
  if (metadata.wildcardImports.length > 0) {
    const wildcardMatches = metadata.wildcardImports
      .map(pkg => byQualifiedName.get(`${pkg}.${name}`))
      .filter((type): type is JavaType => Boolean(type));
    if (wildcardMatches.length === 1) {
      return wildcardMatches[0];
    }
  }
  const matches = bySimpleName.get(name) ?? [];
  return matches.length === 1 ? matches[0] : undefined;
}

function resolveAllTypes(
  typeText: string,
  metadata: SourceMetadata,
  byQualifiedName: Map<string, JavaType>,
  bySimpleName: Map<string, JavaType[]>,
): JavaType[] {
  const resolved = new Map<string, JavaType>();
  for (const candidate of extractTypeIdentifiers(typeText)) {
    const target = resolveType(candidate, metadata, byQualifiedName, bySimpleName);
    if (target) {
      resolved.set(target.id, target);
    }
  }
  return [...resolved.values()];
}

export function analyzeJavaSources(files: JavaSourceFile[]): JavaModel {
  const types: JavaType[] = [];
  const failedFiles: string[] = [];
  const parsedSources: Array<{ root: CstNode; metadata: SourceMetadata }> = [];
  const metadataByTypeId = new Map<string, SourceMetadata>();
  let parsedFiles = 0;

  for (const file of files) {
    try {
      const root = parse(file.content);
      const { imports, wildcardImports } = parseImports(root);
      const metadata: SourceMetadata = {
        packagePath: packageName(root),
        imports,
        wildcardImports,
      };
      const declarations = extractDeclarations(root, file.content, metadata.packagePath, file.path);
      parsedSources.push({ root, metadata });
      for (const type of declarations) {
        types.push(type);
        metadataByTypeId.set(type.id, metadata);
      }
      parsedFiles += 1;
    } catch {
      failedFiles.push(file.path);
    }
  }

  const byQualifiedName = new Map(types.map(type => [type.qualifiedName, type]));
  const bySimpleName = new Map<string, JavaType[]>();
  for (const type of types) {
    const matches = bySimpleName.get(type.name) ?? [];
    matches.push(type);
    bySimpleName.set(type.name, matches);
    const simpleName = type.name.split(".").at(-1)!;
    if (simpleName !== type.name) {
      const simpleMatches = bySimpleName.get(simpleName) ?? [];
      simpleMatches.push(type);
      bySimpleName.set(simpleName, simpleMatches);
    }
  }

  const emptyMetadata: SourceMetadata = { packagePath: "", imports: new Map(), wildcardImports: [] };
  const relationships: JavaRelationship[] = [];

  for (const { root, metadata } of parsedSources) {
    function collectTypeRelationships(node: CstNode, parentName?: string): void {
      const declaration = declarationInfo(node);
      const qualifiedName = declaration
        ? [metadata.packagePath, parentName, declaration.name].filter(Boolean).join(".")
        : undefined;
      const owner = qualifiedName ? byQualifiedName.get(qualifiedName) : undefined;

      if (declaration && owner) {
        const classExtends = childNodes(node, "classExtends")[0];
        const interfaceExtends = childNodes(node, "interfaceExtends")[0];
        const extendsNames = classExtends
          ? [directClassTypeName(classExtends)].filter((name): name is string => Boolean(name))
          : interfaceExtends ? implementedTypeNames(interfaceExtends) : [];
        for (const extendsName of extendsNames) {
          const base = resolveType(extendsName, metadata, byQualifiedName, bySimpleName);
          if (base) {
            relationships.push({ source: owner.id, target: base.id, kind: "extends" });
          }
        }

        if (owner.kind === "class" || owner.kind === "enum" || owner.kind === "record") {
          for (const implementsClause of childNodes(node, "classImplements")) {
            for (const interfaceName of implementedTypeNames(implementsClause)) {
              const implemented = resolveType(interfaceName, metadata, byQualifiedName, bySimpleName);
              if (implemented) {
                relationships.push({ source: owner.id, target: implemented.id, kind: "implements" });
              }
            }
          }
        }
      }

      const nextParentName = declaration
        ? [parentName, declaration.name].filter(Boolean).join(".")
        : parentName;
      for (const elements of Object.values(node.children)) {
        for (const element of elements) {
          if (isCstNode(element)) {
            collectTypeRelationships(element, nextParentName);
          }
        }
      }
    }

    collectTypeRelationships(root);
  }

  for (const owner of types) {
    const metadata = metadataByTypeId.get(owner.id) ?? emptyMetadata;
    for (const field of owner.fields) {
      for (const target of resolveAllTypes(field.type, metadata, byQualifiedName, bySimpleName)) {
        if (target.id !== owner.id) {
          relationships.push({ source: owner.id, target: target.id, kind: "association", label: field.name });
        }
      }
    }
    for (const typeText of owner.referencedTypes) {
      for (const target of resolveAllTypes(typeText, metadata, byQualifiedName, bySimpleName)) {
        if (target.id !== owner.id) {
          relationships.push({ source: owner.id, target: target.id, kind: "dependency" });
        }
      }
    }
  }

  const uniqueRelationships = new Map<string, JavaRelationship>();
  for (const relationship of relationships) {
    uniqueRelationships.set(
      `${relationship.source}\0${relationship.target}\0${relationship.kind}\0${relationship.label ?? ""}`,
      relationship,
    );
  }

  return {
    types: [...byQualifiedName.values()].sort((left, right) => left.qualifiedName.localeCompare(right.qualifiedName)),
    relationships: [...uniqueRelationships.values()],
    parsedFiles,
    failedFiles,
  };
}

export function focusJavaModel(model: JavaModel, sourcePath: string): JavaModel {
  const normalizePath = (path: string): string => {
    const resolved = resolve(path);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const focusPath = normalizePath(sourcePath);
  const focusedTypes = model.types.filter(type => normalizePath(type.sourcePath) === focusPath);
  const focusedIds = new Set(focusedTypes.map(type => type.id));
  const relationships = model.relationships.filter(relationship => (
    focusedIds.has(relationship.source) || focusedIds.has(relationship.target)
  ));
  const visibleIds = new Set(focusedIds);
  for (const relationship of relationships) {
    visibleIds.add(relationship.source);
    visibleIds.add(relationship.target);
  }

  return {
    ...model,
    types: model.types.filter(type => visibleIds.has(type.id)),
    relationships,
  };
}

export function aggregateRelationships(relationships: JavaRelationship[]): AggregatedRelationship[] {
  const grouped = new Map<string, AggregatedRelationship>();
  for (const relationship of relationships) {
    const key = `${relationship.source}\0${relationship.target}\0${relationship.kind}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        source: relationship.source,
        target: relationship.target,
        kind: relationship.kind,
        labels: [],
      };
      grouped.set(key, entry);
    }
    if (relationship.label && !entry.labels.includes(relationship.label)) {
      entry.labels.push(relationship.label);
    }
  }
  return [...grouped.values()];
}

export function filterJavaModel(
  model: JavaModel,
  options: Pick<DiagramFilterOptions, "showAssociations" | "showDependencies" | "hideIsolated" | "selectedPackage">,
): { types: JavaType[]; relationships: JavaRelationship[] } {
  let relationships = model.relationships.filter(relationship => {
    if (!options.showAssociations && relationship.kind === "association") return false;
    if (!options.showDependencies && relationship.kind === "dependency") return false;
    return true;
  });

  let types = model.types;
  if (options.selectedPackage) {
    const packageTypeIds = new Set(
      types.filter(type => type.packageName === options.selectedPackage).map(type => type.id),
    );
    relationships = relationships.filter(relationship =>
      packageTypeIds.has(relationship.source) || packageTypeIds.has(relationship.target),
    );
    const visibleIds = new Set(packageTypeIds);
    for (const relationship of relationships) {
      visibleIds.add(relationship.source);
      visibleIds.add(relationship.target);
    }
    types = types.filter(type => visibleIds.has(type.id));
  }

  if (options.hideIsolated) {
    const connectedIds = new Set<string>();
    for (const relationship of relationships) {
      connectedIds.add(relationship.source);
      connectedIds.add(relationship.target);
    }
    types = types.filter(type => connectedIds.has(type.id));
  }

  return { types, relationships };
}

export function toMermaidDiagram(types: JavaType[], relationships: AggregatedRelationship[]): string {
  const safeId = (id: string): string => id.replace(/[^A-Za-z0-9_]/g, "_");
  const lines = ["classDiagram"];
  for (const type of types) {
    const id = safeId(type.id);
    lines.push(`  class ${id}["${type.name}"] {`);
    if (type.kind !== "class") {
      lines.push(`    <<${type.kind}>>`);
    }
    for (const field of type.fields) {
      lines.push(`    ${field.visibility}${field.type ? `${field.type} ` : ""}${field.name}`);
    }
    for (const method of type.methods) {
      const params = method.parameters.map(param => `${param.type}${param.name ? ` ${param.name}` : ""}`).join(", ");
      const ret = method.returnType ? ` ${method.returnType}` : "";
      lines.push(`    ${method.visibility}${method.name}(${params})${ret}`);
    }
    lines.push("  }");
  }
  for (const rel of relationships) {
    const src = safeId(rel.source);
    const dst = safeId(rel.target);
    if (rel.kind === "extends") {
      lines.push(`  ${dst} <|-- ${src}`);
    } else if (rel.kind === "implements") {
      lines.push(`  ${dst} <|.. ${src}`);
    } else if (rel.kind === "dependency") {
      lines.push(`  ${src} ..> ${dst} : uses`);
    } else {
      const label = rel.labels.length > 0 ? ` : ${rel.labels.join(", ")}` : "";
      lines.push(`  ${src} --> ${dst}${label}`);
    }
  }
  return lines.join("\n");
}
