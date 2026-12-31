# Follow-ups

Deferred work for the agent-profiles extension. Each item below was intentionally left out of the
initial scope.

## 1. Skill sets

Add optional skill sets, such as `typescript` or `aws`. A caller passes them to `agent_profile_get`
(for example, `skillsets: ["typescript"]`). The tool then adds language- or platform-specific skills
to the output for the current project, and the profiles stay agnostic. This needs skill-set definition
files and a tool to list them.

## 2. Migrate the other profiles

Convert the remaining 14 Markdown profiles to YAML: aiden, diego, felix, holly, isla, lena, marcus,
mia, nathan, omar, priya, sofia, theo, zara. Holly's roster table goes into `content`.

## 3. Retire the skill-based routing

Update or retire the `agent-profiles` skill in `~/git/agent-profiles` so it points to the new tools.

## 4. Inline AAS content

Optionally inline AAS skill content, if the catalog gets a readable on-disk location or a TypeScript
API.

## 5. Validation extras

Optionally check that boundary handoff targets exist, and that skill files exist when the `~/` paths
are expanded.