# Limitations

Unused inspects local source text and known conventions. A candidate means
the scan found no evidence of use in its configured scope. External consumers,
runtime routing, unsupported syntax, and untracked ignored files can hide references.

The scanner reads project configuration as data and never runs project code.
Framework configuration scripts can reduce coverage. Provide explicit mappings
when the framework uses custom aliases or public roots. Symbolic links and
nested repository boundaries can also reduce coverage. Use an isolated read-only
checkout for repositories that may be modified concurrently by another process.

The public preview benchmarks and cross-platform release checks are pending.
