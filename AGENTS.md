# Global Agents Profile & Context
Foundational system context, user profile, and global rules for all swarm agents.
Swarm Orchestration & Delegation Rules
Discover Before Partitioning: Never guess file paths or lists. When target files are unknown, list verified paths first, then partition the confirmed list.
Parallel Workload Partitioning: Partition independent multi-file workloads across 3–5 concurrent workers (~10-iteration limit per worker). Never assign large batches to a single worker.
