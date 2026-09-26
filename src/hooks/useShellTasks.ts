import {useState, useEffect} from 'react';
import {taskManager, type ShellTask} from '../tools/shell/ShellTaskManager.js';


export function useShellTasks() {
    const [tasks, setTasks] = useState<ShellTask[]>([]);

    useEffect(() => {
        const update = () => setTasks([...taskManager.getAllTasks()]);
        update();
        return taskManager.subscribe(update);
    }, []);

    return tasks;
}