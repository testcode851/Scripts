# -*- coding: utf-8 -*-
"""
Created on Thu Jun 25 14:08:28 2026

@author: u64746
"""

class RetrieverRegistry:

    def __init__(self):
        self._registry = {}

    def register(self, task_name: str):
        """
        A decorator to register concrete retriever classes that are built
        ont the retriever abstract base class
        """
        def decorator(cls):
            if task_name in self._registry:
                raise ValueError(f"Task name '{task_name}' is already registered by {self._registry[task_name].__name__}.")
            self._registry[task_name] = cls
            return cls
        return decorator

    def get_retriever(self, task_name: str):
        """
        Retrieves a task class from the registry.
        """
        if task_name not in self._registry:
            raise KeyError(f"Task '{task_name}' is not registered. Available: {list(self._registry.keys())}")
        return self._registry[task_name]


# We instantiate a single global instance of the registry to use across the project.
retriever_registry = RetrieverRegistry()


