import * as fs from 'fs';
import * as path from 'path';
import { ProjectType } from './types';

export class ProjectDetector {
  public static detect(cwd: string): ProjectType {
    if (fs.existsSync(path.join(cwd, 'package.json'))) {
      if (fs.existsSync(path.join(cwd, 'tsconfig.json'))) {
        return "TypeScript";
      }
      return "Node";
    }
    if (['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Pipfile'].some(f => fs.existsSync(path.join(cwd, f))) || ProjectDetector.hasPythonSources(cwd)) {
      return "Python";
    }
    if (fs.existsSync(path.join(cwd, 'go.mod'))) {
      return "Go";
    }
    if (fs.existsSync(path.join(cwd, 'Cargo.toml'))) {
      return "Rust";
    }
    if (fs.existsSync(path.join(cwd, 'pom.xml')) || fs.existsSync(path.join(cwd, 'build.gradle'))) {
      return "Java";
    }
    
    return "Unknown";
  }

  /** Plain Python with no packaging file: .py files at the top, or a tests folder of test_*.py. */
  private static hasPythonSources(cwd: string): boolean {
    const list = (dir: string): string[] => {
      try {
        return fs.readdirSync(dir);
      } catch {
        return [];
      }
    };
    if (list(cwd).some(f => f.endsWith('.py'))) return true;
    return ['tests', 'test'].some(d => list(path.join(cwd, d)).some(f => /^test_.*\.py$|_test\.py$/.test(f)));
  }
}
